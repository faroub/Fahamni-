import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';

import { db } from '../src/db/index.ts';
import { resolvePgConnection, selectDatabaseUrlFromEnv } from '../src/db/connectionConfig.ts';
import {
  branches,
  educationLevels,
  exams,
  profiles,
  subjects,
} from '../src/db/schema.ts';
import { uploadAndLinkExamPdf } from '../src/db/documents.ts';

export function toGoogleDriveDirectUrl(url: string): string {
  if (!url) return '';
  const driveMatch = /\/file\/d\/([a-zA-Z0-9_-]+)/.exec(url) || /id=([a-zA-Z0-9_-]+)/.exec(url);
  if (driveMatch && (url.includes('drive.google.com') || url.includes('docs.google.com'))) {
    return `https://drive.google.com/uc?export=download&confirm=t&id=${driveMatch[1]}`;
  }
  return url;
}

export interface ManifestFileEntry {
  slug: string;
  title: string;
  arabicTitle?: string;
  program: 'BAC' | 'BEM' | 'UNIVERSITY';
  year: number;
  sessionLabel?: string;
  subject: string;
  subjectArabic?: string;
  branch?: string | null;
  branchArabic?: string | null;
  coeff?: number;
  durationMinutes?: number;
  source?: string;
  examPdfPath?: string;
  solutionPdfPath?: string;
  examPdfUrl?: string;
  solutionPdfUrl?: string;
  visibility?: 'PUBLIC' | 'AUTHENTICATED' | 'PRIVATE';
  topics?: string[];
}

export interface ManifestPayload {
  generatedAt?: string;
  sourceName?: string;
  totalExams?: number;
  exams: ManifestFileEntry[];
}

export function sanitizeActivePdfBuffer(buffer: Buffer): Buffer {
  let text = buffer.toString('latin1');
  if (
    /\/(JavaScript|JS|Launch|RichMedia|XFA|EmbeddedFiles|OpenAction|AA|GoToR|GoToE|SubmitForm|ImportData|Sound|Movie)\b/i.test(
      text
    )
  ) {
    text = text.replace(
      /\/(JavaScript|JS|Launch|RichMedia|XFA|EmbeddedFiles|OpenAction|AA|GoToR|GoToE|SubmitForm|ImportData|Sound|Movie)\b/gi,
      (match) => `/N${match.slice(1)}`
    );
  }
  return Buffer.from(text, 'latin1');
}

async function resolveOrCreateAdminUid(): Promise<string> {
  const [existingAdmin] = await db
    .select({ uid: profiles.uid })
    .from(profiles)
    .where(eq(profiles.role, 'ADMIN'))
    .limit(1);

  if (existingAdmin) {
    return existingAdmin.uid;
  }

  const adminUid = `system-admin-ingest-${crypto.randomUUID().slice(0, 8)}`;
  await db.insert(profiles).values({
    uid: adminUid,
    email: 'admin.ingest@fahamni.dz',
    fullName: 'FAHAMNI System Admin',
    arabicName: 'المشرف النظامي',
    role: 'ADMIN',
    preferredLang: 'fr',
    isActive: true,
  });
  return adminUid;
}

async function resolveSubjectId(
  subjectName: string,
  arabicName?: string
): Promise<number> {
  const [existing] = await db
    .select({ id: subjects.id })
    .from(subjects)
    .where(eq(subjects.name, subjectName))
    .limit(1);

  if (existing) {
    return existing.id;
  }

  const baseCode = subjectName.toUpperCase().replace(/[^A-Z0-9]/g, '_').replace(/_+/g, '_').slice(0, 22);
  const code = `${baseCode}_${crypto.randomUUID().slice(0, 6)}`;

  const [inserted] = await db
    .insert(subjects)
    .values({
      code,
      name: subjectName,
      arabicName: arabicName || subjectName,
      coefficient: 4,
    })
    .onConflictDoNothing()
    .returning({ id: subjects.id });

  if (inserted) return inserted.id;

  const [fallback] = await db
    .select({ id: subjects.id })
    .from(subjects)
    .where(eq(subjects.name, subjectName))
    .limit(1);

  return fallback.id;
}

async function resolveBranchId(
  branchName?: string | null,
  branchArabic?: string | null
): Promise<number | null> {
  if (!branchName) return null;

  const [existing] = await db
    .select({ id: branches.id })
    .from(branches)
    .where(eq(branches.name, branchName))
    .limit(1);

  if (existing) {
    return existing.id;
  }

  const [bacLevel] = await db
    .select({ id: educationLevels.id })
    .from(educationLevels)
    .where(eq(educationLevels.code, 'BAC'))
    .limit(1);
  const [fallbackLevel] = bacLevel
    ? [bacLevel]
    : await db.select({ id: educationLevels.id }).from(educationLevels).limit(1);

  const levelId = fallbackLevel?.id ?? 1;
  const baseCode = branchName.toUpperCase().replace(/[^A-Z0-9]/g, '_').replace(/_+/g, '_').slice(0, 22);
  const code = `${baseCode}_${crypto.randomUUID().slice(0, 6)}`;

  const [inserted] = await db
    .insert(branches)
    .values({
      levelId,
      code,
      name: branchName,
      arabicName: branchArabic || branchName,
    })
    .onConflictDoNothing()
    .returning({ id: branches.id });

  if (inserted) return inserted.id;

  const [fallback] = await db
    .select({ id: branches.id })
    .from(branches)
    .where(eq(branches.name, branchName))
    .limit(1);

  return fallback?.id ?? null;
}

export async function ingestExamDocumentsFromManifest(options?: {
  manifestPath?: string;
  dryRun?: boolean;
}): Promise<{
  totalEntries: number;
  processedExams: number;
  examPdfsLinked: number;
  solutionPdfsLinked: number;
}> {
  const baseDir = path.resolve(process.cwd());
  const possiblePaths = [
    options?.manifestPath,
    path.join(baseDir, 'exam_doc', 'manifest.json'),
  ].filter(Boolean) as string[];

  let manifestFile = '';
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      manifestFile = p;
      break;
    }
  }

  if (!manifestFile) {
    throw new Error(
      `Manifest file not found. Tried paths:\n${possiblePaths.map((p) => ` - ${p}`).join('\n')}`
    );
  }

  const manifestDir = path.dirname(manifestFile);
  const rawJson = fs.readFileSync(manifestFile, 'utf8');
  const payload = JSON.parse(rawJson) as ManifestPayload;

  const entries = payload.exams || [];
  console.log(`[ingest-exams] Reading manifest from: ${manifestFile}`);
  console.log(`[ingest-exams] Found ${entries.length} exam entries.`);

  if (options?.dryRun) {
    console.log('[ingest-exams] Dry-run enabled. Skipping database mutations.');
    return {
      totalEntries: entries.length,
      processedExams: 0,
      examPdfsLinked: 0,
      solutionPdfsLinked: 0,
    };
  }

  const adminUid = await resolveOrCreateAdminUid();
  let processedExams = 0;
  let examPdfsLinked = 0;
  let solutionPdfsLinked = 0;

  // Ensure default education levels exist
  const levelSeeds = [
    { code: 'BEM', name: 'Middle School (BEM)', arabicName: 'التعليم المتوسط — البيام', sortOrder: 1 },
    { code: 'BAC', name: 'Secondary (BAC)', arabicName: 'التعليم الثانوي — البكالوريا', sortOrder: 2 },
    { code: 'UNIVERSITY', name: 'University (LMD)', arabicName: 'التعليم الجامعي', sortOrder: 3 },
  ];
  for (const lvl of levelSeeds) {
    await db.insert(educationLevels).values(lvl).onConflictDoNothing();
  }

  for (const entry of entries) {
    const subjectId = await resolveSubjectId(entry.subject, entry.subjectArabic);
    const branchId = await resolveBranchId(entry.branch, entry.branchArabic);

    // Look up existing exam by slug
    const [existingExam] = await db
      .select()
      .from(exams)
      .where(eq(exams.slug, entry.slug))
      .limit(1);

    let examId: number;
    if (existingExam) {
      examId = existingExam.id;
    } else {
      const [insertedExam] = await db
        .insert(exams)
        .values({
          slug: entry.slug,
          title: entry.title,
          arabicTitle: entry.arabicTitle || entry.title,
          program: entry.program || 'BAC',
          year: entry.year,
          sessionLabel: entry.sessionLabel || 'Session Principale',
          subjectId,
          branchId,
          coeff: entry.coeff || 4,
          durationMinutes: entry.durationMinutes || 180,
          source: entry.source || 'ONEC Official Archive',
          verificationStatus: 'VERIFIED',
          publicationStatus: 'PUBLISHED',
          topicsJson: entry.topics || [],
        })
        .returning({ id: exams.id });
      examId = insertedExam.id;
    }

    processedExams += 1;

    // Link Exam Sujet PDF
    if (entry.examPdfPath) {
      const candidatePaths = [
        path.join(manifestDir, entry.examPdfPath),
        path.join(baseDir, 'exam_doc', entry.examPdfPath),
      ];

      let pdfBuffer: Buffer | null = null;
      let pdfFilename = path.basename(entry.examPdfPath);

      for (const cp of candidatePaths) {
        if (fs.existsSync(cp)) {
          pdfBuffer = fs.readFileSync(cp);
          break;
        }
      }

      if (!pdfBuffer && entry.examPdfUrl) {
        try {
          const targetUrl = toGoogleDriveDirectUrl(entry.examPdfUrl);
          const fetchRes = await fetch(targetUrl, { signal: AbortSignal.timeout(20_000) });
          if (fetchRes.ok) {
            pdfBuffer = Buffer.from(await fetchRes.arrayBuffer());
          }
        } catch {
          // Non-blocking fetch retry
        }
      }

      if (pdfBuffer && pdfBuffer.length > 500) {
        const cleanBuffer = sanitizeActivePdfBuffer(pdfBuffer);
        await uploadAndLinkExamPdf({
          examId,
          target: 'ORIGINAL_EXAM',
          fileBase64: cleanBuffer.toString('base64'),
          originalFilename: pdfFilename,
          actorUid: adminUid,
          visibility: entry.visibility || 'PUBLIC',
        });
        examPdfsLinked += 1;
      }
    }

    // Link Official Solution Corrigé PDF
    if (entry.solutionPdfPath) {
      const candidatePaths = [
        path.join(manifestDir, entry.solutionPdfPath),
        path.join(baseDir, 'exam_doc', entry.solutionPdfPath),
      ];

      let pdfBuffer: Buffer | null = null;
      let pdfFilename = path.basename(entry.solutionPdfPath);

      for (const cp of candidatePaths) {
        if (fs.existsSync(cp)) {
          pdfBuffer = fs.readFileSync(cp);
          break;
        }
      }

      if (!pdfBuffer && entry.solutionPdfUrl) {
        try {
          const targetUrl = toGoogleDriveDirectUrl(entry.solutionPdfUrl);
          const fetchRes = await fetch(targetUrl, { signal: AbortSignal.timeout(20_000) });
          if (fetchRes.ok) {
            pdfBuffer = Buffer.from(await fetchRes.arrayBuffer());
          }
        } catch {
          // Non-blocking fetch retry
        }
      }

      if (pdfBuffer && pdfBuffer.length > 500) {
        const cleanBuffer = sanitizeActivePdfBuffer(pdfBuffer);
        await uploadAndLinkExamPdf({
          examId,
          target: 'OFFICIAL_SOLUTION',
          fileBase64: cleanBuffer.toString('base64'),
          originalFilename: pdfFilename,
          actorUid: adminUid,
          visibility: entry.visibility || 'PUBLIC',
        });
        solutionPdfsLinked += 1;
      }
    }
  }

  return {
    totalEntries: entries.length,
    processedExams,
    examPdfsLinked,
    solutionPdfsLinked,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');

  if (!selectDatabaseUrlFromEnv(process.env)) {
    process.env.SQL_HOST = process.env.SQL_HOST || '127.0.0.1';
    process.env.SQL_PORT = process.env.SQL_PORT || '5432';
    process.env.SQL_USER = process.env.SQL_USER || 'postgres';
    process.env.SQL_PASSWORD = process.env.SQL_PASSWORD || 'postgres_test_password';
    process.env.SQL_DB_NAME = process.env.SQL_DB_NAME || 'fahamni';
  }

  const resolvedDb = resolvePgConnection({ defaultLocalhostDb: 'fahamni' });

  console.log(`============================================================`);
  console.log(`FAHAMNI Algerian Exam Documents Ingestion Engine`);
  console.log(`Dry Run:  ${dryRun}`);
  console.log(
    `Database: ${resolvedDb.host}:${resolvedDb.port}/${resolvedDb.database || 'fahamni'} (${
      resolvedDb.isNeonHost ? 'Neon PostgreSQL + TLS' : resolvedDb.source
    })`
  );
  console.log(`============================================================\n`);

  const outcome = await ingestExamDocumentsFromManifest({ dryRun });

  console.log(`\n============================================================`);
  console.log(`[ingest-exams] INGESTION COMPLETE:`);
  console.log(`  - Manifest entries evaluated: ${outcome.totalEntries}`);
  console.log(`  - Exams created/linked in DB: ${outcome.processedExams}`);
  console.log(`  - Exam Sujet PDFs stored:     ${outcome.examPdfsLinked}`);
  console.log(`  - Solution Corrigé PDFs stored: ${outcome.solutionPdfsLinked}`);
  console.log(`============================================================\n`);
}

if (typeof process.argv[1] === 'string' && process.argv[1].includes('ingest-exam-docs')) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[ingest-exams] Fatal error:', err);
      process.exit(1);
    });
}
