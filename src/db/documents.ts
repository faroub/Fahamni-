import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  branches,
  departments,
  documents,
  exams,
  examSolutions,
  faculties,
  profiles,
  subjects,
  universities,
} from './schema.ts';
import { HydratedUserAccount, recordAuditLog } from './users.ts';

const STORAGE_ROOT = path.resolve(process.cwd(), 'storage', 'documents');
const MAX_PDF_BYTES = 12 * 1024 * 1024; // 12 MB
const SAFE_STORAGE_KEY_RE = /^[a-f0-9-]{16,64}\.pdf$/i;
const SAFE_STAGING_KEY_RE = /^[a-f0-9-]{16,64}\.pdf\.tmp$/i;
const PDF_ACTIVE_CONTENT_RE = /\/(JavaScript|JS|Launch|RichMedia|XFA|EmbeddedFiles)\b/i;

export type PdfLinkTarget = 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION';
export type DocumentVisibility = 'PUBLIC' | 'AUTHENTICATED' | 'PRIVATE';

function ensureStorageDir(): void {
  if (!fs.existsSync(STORAGE_ROOT)) {
    fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  }
}

export function getDocumentStorageRoot(): string {
  ensureStorageDir();
  return STORAGE_ROOT;
}

function resolveConfinedPath(storageKey: string): string {
  if (!SAFE_STORAGE_KEY_RE.test(storageKey)) {
    throw new Error('Invalid document storage key.');
  }
  const resolved = path.resolve(STORAGE_ROOT, storageKey);
  if (!resolved.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error('Document path escapes confined storage directory.');
  }
  return resolved;
}

function resolveConfinedStagingPath(stagingKey: string): string {
  if (!SAFE_STAGING_KEY_RE.test(stagingKey)) {
    throw new Error('Invalid document staging key.');
  }
  const resolved = path.resolve(STORAGE_ROOT, stagingKey);
  if (!resolved.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error('Document staging path escapes confined storage directory.');
  }
  return resolved;
}

async function safeUnlinkFile(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      console.error('Failed to remove file from storage:', err);
    }
  }
}

export function sanitizePdfFilename(rawFilename: string): string {
  const base = path.basename(String(rawFilename || 'document.pdf')).trim();
  const cleaned = base
    .replace(/[\r\n\t\0"'<>|\\/:*?]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/[^\x20-\x7E]/g, '')
    .slice(0, 110);

  const withoutExt = cleaned.replace(/\.pdf$/i, '') || 'fahamni-document';
  return `${withoutExt}.pdf`;
}

function decodeAndValidatePdfBase64(rawBase64: string): {
  buffer: Buffer;
  sha256Checksum: string;
} {
  const trimmed = String(rawBase64 || '').trim();
  if (!trimmed) {
    throw new Error('Empty PDF payload.');
  }

  let body = trimmed;
  if (trimmed.startsWith('data:')) {
    const match = /^data:application\/pdf(?:;[^,]*)?;base64,([\s\S]+)$/i.exec(trimmed);
    if (!match) {
      throw new Error('Invalid file format: only genuine PDF files (%PDF-) are accepted.');
    }
    body = match[1];
  } else if (trimmed.includes(',')) {
    throw new Error('Invalid file format: malformed Base64 payload.');
  }

  const stripped = body.replace(/[\r\n\t ]+/g, '');
  const maxEncodedChars = Math.ceil((MAX_PDF_BYTES * 4) / 3) + 64;
  if (stripped.length > maxEncodedChars) {
    throw new Error('PDF exceeds the maximum allowed size of 12 MB.');
  }
  if (
    stripped.length < 4 ||
    stripped.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)
  ) {
    throw new Error('Invalid file format: malformed Base64 PDF payload.');
  }

  const buffer = Buffer.from(stripped, 'base64');
  if (buffer.toString('base64') !== stripped) {
    throw new Error('Invalid file format: non-canonical Base64 PDF payload.');
  }
  if (buffer.length < 32) {
    throw new Error('Uploaded file is too small to be a valid PDF document.');
  }
  if (buffer.length > MAX_PDF_BYTES) {
    throw new Error('PDF exceeds the maximum allowed size of 12 MB.');
  }

  // Strict PDF magic-byte verification (%PDF-)
  const magic = buffer.subarray(0, 5).toString('ascii');
  if (magic !== '%PDF-') {
    throw new Error('Invalid file format: only genuine PDF files (%PDF-) are accepted.');
  }

  // Reject PDFs containing active script/launch/embedded exploit actions
  const latin1Sample = buffer.toString('latin1');
  if (PDF_ACTIVE_CONTENT_RE.test(latin1Sample)) {
    throw new Error('Invalid file format: active PDF scripts or embedded executables are not permitted.');
  }

  const sha256Checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  return { buffer, sha256Checksum };
}

function normalizeDocIdempotencyKey(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  return trimmed;
}

export async function saveValidatedPdfDocument(
  params: {
    fileBase64: string;
    originalFilename: string;
    uploadedByUid: string;
    visibility?: DocumentVisibility;
    idempotencyKey?: string | null;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  const { buffer, sha256Checksum } = decodeAndValidatePdfBase64(params.fileBase64);
  const safeFilename = sanitizePdfFilename(params.originalFilename);
  const idempotencyKey = normalizeDocIdempotencyKey(params.idempotencyKey);
  const storageKey = `${crypto.randomUUID()}.pdf`;

  ensureStorageDir();
  const stagingPath = resolveConfinedStagingPath(`${storageKey}.tmp`);
  const finalPath = resolveConfinedPath(storageKey);

  let promoted = false;
  try {
    // Stage validated file to disk BEFORE opening the DB transaction so disk I/O doesn't extend tx locks
    await fs.promises.writeFile(stagingPath, buffer, { mode: 0o640 });

    const doc = await db.transaction(async (tx) => {
      if (idempotencyKey) {
        const [existing] = await tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.uploadedByUid, params.uploadedByUid),
              eq(documents.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (existing) {
          return existing;
        }
      }

      const [inserted] = await tx
        .insert(documents)
        .values({
          storageKey,
          originalFilename: safeFilename,
          mimeType: 'application/pdf',
          sizeBytes: buffer.length,
          sha256Checksum,
          uploadedByUid: params.uploadedByUid,
          visibility: params.visibility ?? 'AUTHENTICATED',
          idempotencyKey,
        })
        .returning();

      await fs.promises.rename(stagingPath, finalPath);
      promoted = true;

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return inserted;
    });

    // If an idempotent replay returned an earlier doc, clean up our unused staging file
    if (!promoted) {
      await safeUnlinkFile(stagingPath);
    }

    return doc;
  } catch (error) {
    await safeUnlinkFile(stagingPath);
    if (promoted) {
      await safeUnlinkFile(finalPath);
    }
    console.error('Database error in saveValidatedPdfDocument:', error);
    throw new Error('Failed to store PDF document.', { cause: error });
  }
}

/**
 * Atomically validates, stages, stores PDF metadata, links it to the target exam
 * (or upserts the official/AI exam_solutions row without duplicate races), records
 * the audit log, and promotes the physical file — rolling back both DB rows and
 * disk files completely on any failure.
 */
export async function uploadAndLinkExamPdf(
  params: {
    examId: number;
    target: PdfLinkTarget;
    fileBase64: string;
    originalFilename: string;
    actorUid: string;
    visibility?: DocumentVisibility;
    idempotencyKey?: string | null;
  },
  internalOptions?: {
    beforeFilePromoteHook?: () => Promise<void>;
    beforeCommitHook?: () => Promise<void>;
  }
) {
  const { buffer, sha256Checksum } = decodeAndValidatePdfBase64(params.fileBase64);
  const safeFilename = sanitizePdfFilename(params.originalFilename);
  const idempotencyKey = normalizeDocIdempotencyKey(params.idempotencyKey);
  const storageKey = `${crypto.randomUUID()}.pdf`;

  ensureStorageDir();
  const stagingPath = resolveConfinedStagingPath(`${storageKey}.tmp`);
  const finalPath = resolveConfinedPath(storageKey);

  let promoted = false;
  try {
    // Stage validated file before DB transaction to keep PostgreSQL lock duration minimal
    await fs.promises.writeFile(stagingPath, buffer, { mode: 0o640 });

    const result = await db.transaction(async (tx) => {
      // Lock the target exam row to serialize concurrent PDF uploads/links to the same exam
      const [examRow] = await tx
        .select()
        .from(exams)
        .where(eq(exams.id, params.examId))
        .for('update');

      if (!examRow) {
        throw new Error('Exam not found.');
      }

      // Check idempotency key inside transaction
      if (idempotencyKey) {
        const [existingDoc] = await tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.uploadedByUid, params.actorUid),
              eq(documents.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);

        if (existingDoc) {
          return {
            document: existingDoc,
            link: {
              examId: params.examId,
              examSlug: examRow.slug,
              documentId: existingDoc.id,
              target: params.target,
            },
            idempotentReplay: true,
          };
        }
      }

      const [insertedDoc] = await tx
        .insert(documents)
        .values({
          storageKey,
          originalFilename: safeFilename,
          mimeType: 'application/pdf',
          sizeBytes: buffer.length,
          sha256Checksum,
          uploadedByUid: params.actorUid,
          visibility: params.visibility ?? 'AUTHENTICATED',
          idempotencyKey,
        })
        .returning();

      const now = new Date();
      if (params.target === 'ORIGINAL_EXAM') {
        await tx
          .update(exams)
          .set({
            originalDocumentId: insertedDoc.id,
            updatedAt: now,
          })
          .where(eq(exams.id, params.examId));
      } else {
        const isOfficial = params.target === 'OFFICIAL_SOLUTION';
        const solutionType = isOfficial ? 'OFFICIAL_MINISTRY' : 'AI_GENERATED';
        const verificationStatus = isOfficial ? 'VERIFIED' : 'AI_ASSISTED';

        // Atomic UPSERT using unique (exam_id, is_official) — eliminates duplicate rows under concurrency
        await tx
          .insert(examSolutions)
          .values({
            examId: params.examId,
            solutionType,
            isOfficial,
            verificationStatus,
            summaryText: isOfficial
              ? 'Official Ministry / ONEC solution PDF uploaded by FAHAMNI Administration.'
              : 'AI-generated pedagogical solution PDF (distinct from official correction).',
            solutionDocumentId: insertedDoc.id,
            createdByUid: params.actorUid,
          })
          .onConflictDoUpdate({
            target: [examSolutions.examId, examSolutions.isOfficial],
            set: {
              solutionDocumentId: insertedDoc.id,
              solutionType,
              verificationStatus,
            },
          });
      }

      await recordAuditLog(
        {
          actorUid: params.actorUid,
          action: 'ADMIN_UPLOAD_EXAM_PDF',
          entityType: 'exam_document',
          entityId: String(insertedDoc.id),
          metadata: {
            examId: params.examId,
            examSlug: examRow.slug,
            target: params.target,
            originalFilename: insertedDoc.originalFilename,
            sizeBytes: insertedDoc.sizeBytes,
          },
        },
        tx
      );

      if (internalOptions?.beforeFilePromoteHook) {
        await internalOptions.beforeFilePromoteHook();
      }

      // Atomic POSIX rename promotes the staged PDF into its canonical path right before commit
      await fs.promises.rename(stagingPath, finalPath);
      promoted = true;

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        document: insertedDoc,
        link: {
          examId: params.examId,
          examSlug: examRow.slug,
          documentId: insertedDoc.id,
          target: params.target,
        },
        idempotentReplay: false,
      };
    });

    if (result.idempotentReplay) {
      await safeUnlinkFile(stagingPath);
    }

    return result;
  } catch (error) {
    // Always remove staged or promoted file if transaction failed or rolled back
    await safeUnlinkFile(stagingPath);
    if (promoted) {
      await safeUnlinkFile(finalPath);
    }
    console.error('Database error in uploadAndLinkExamPdf:', error);
    if (
      error instanceof Error &&
      (error.message === 'Exam not found.' ||
        error.message.includes('Invalid file format') ||
        error.message.includes('maximum allowed size') ||
        error.message.includes('too small') ||
        error.message.includes('Empty PDF'))
    ) {
      throw error;
    }
    throw new Error('Failed to upload and link PDF document to exam.', { cause: error });
  }
}

export async function linkPdfToExam(
  params: {
    examId: number;
    documentId: number;
    target: PdfLinkTarget;
    actorUid: string;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  try {
    return await db.transaction(async (tx) => {
      const [examRow] = await tx
        .select()
        .from(exams)
        .where(eq(exams.id, params.examId))
        .for('update');

      if (!examRow) {
        throw new Error('Exam not found.');
      }

      const [docRow] = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(eq(documents.id, params.documentId))
        .limit(1);

      if (!docRow) {
        throw new Error('Document not found.');
      }

      if (params.target === 'ORIGINAL_EXAM') {
        await tx
          .update(exams)
          .set({
            originalDocumentId: params.documentId,
            updatedAt: new Date(),
          })
          .where(eq(exams.id, params.examId));
      } else {
        const isOfficial = params.target === 'OFFICIAL_SOLUTION';
        const solutionType = isOfficial ? 'OFFICIAL_MINISTRY' : 'AI_GENERATED';
        const verificationStatus = isOfficial ? 'VERIFIED' : 'AI_ASSISTED';

        await tx
          .insert(examSolutions)
          .values({
            examId: params.examId,
            solutionType,
            isOfficial,
            verificationStatus,
            summaryText: isOfficial
              ? 'Official Ministry / ONEC solution PDF uploaded by FAHAMNI Administration.'
              : 'AI-generated pedagogical solution PDF (distinct from official correction).',
            solutionDocumentId: params.documentId,
            createdByUid: params.actorUid,
          })
          .onConflictDoUpdate({
            target: [examSolutions.examId, examSolutions.isOfficial],
            set: {
              solutionDocumentId: params.documentId,
              solutionType,
              verificationStatus,
            },
          });
      }

      await recordAuditLog(
        {
          actorUid: params.actorUid,
          action: 'ADMIN_UPLOAD_EXAM_PDF',
          entityType: 'exam_document',
          entityId: String(params.documentId),
          metadata: {
            examId: params.examId,
            examSlug: examRow.slug,
            target: params.target,
          },
        },
        tx
      );

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        examId: params.examId,
        examSlug: examRow.slug,
        documentId: params.documentId,
        target: params.target,
      };
    });
  } catch (error) {
    console.error('Database error in linkPdfToExam:', error);
    if (
      error instanceof Error &&
      (error.message === 'Exam not found.' || error.message === 'Document not found.')
    ) {
      throw error;
    }
    throw new Error('Failed to link PDF document to exam.', { cause: error });
  }
}

export async function getDocumentBinaryForUser(
  docId: number,
  account: HydratedUserAccount
): Promise<{
  doc: typeof documents.$inferSelect;
  buffer: Buffer;
} | null> {
  try {
    const [doc] = await db.select().from(documents).where(eq(documents.id, docId)).limit(1);
    if (!doc) return null;

    if (
      doc.visibility === 'PRIVATE' &&
      account.role !== 'ADMIN' &&
      doc.uploadedByUid !== account.uid
    ) {
      const err = new Error('Forbidden: you do not have permission to access this private document.');
      (err as Error & { statusCode?: number }).statusCode = 403;
      throw err;
    }

    // Prevent students from bypassing exam publication rules via direct /api/documents/:docId lookup
    if (account.role !== 'ADMIN') {
      const [directLinkedExams, solutionLinkedExams] = await Promise.all([
        db
          .select({ publicationStatus: exams.publicationStatus })
          .from(exams)
          .where(eq(exams.originalDocumentId, docId)),
        db
          .select({ publicationStatus: exams.publicationStatus })
          .from(examSolutions)
          .innerJoin(exams, eq(examSolutions.examId, exams.id))
          .where(eq(examSolutions.solutionDocumentId, docId)),
      ]);
      const allLinked = [...directLinkedExams, ...solutionLinkedExams];
      if (allLinked.length > 0 && !allLinked.some((e) => e.publicationStatus === 'PUBLISHED')) {
        const err = new Error('Forbidden: this document belongs to an unpublished exam.');
        (err as Error & { statusCode?: number }).statusCode = 403;
        throw err;
      }
    }

    const filePath = resolveConfinedPath(doc.storageKey);
    if (!fs.existsSync(filePath)) {
      return null;
    }

    const buffer = await fs.promises.readFile(filePath);
    return { doc, buffer };
  } catch (error) {
    if (error instanceof Error && (error as Error & { statusCode?: number }).statusCode === 403) {
      throw error;
    }
    console.error('Error reading document binary:', error);
    throw new Error('Unable to read stored PDF document.', { cause: error });
  }
}

export async function incrementExamDownloadCount(examId: number): Promise<void> {
  try {
    await db
      .update(exams)
      .set({ downloadCount: sql`${exams.downloadCount} + 1` })
      .where(eq(exams.id, examId));
  } catch (error) {
    console.error('Failed to increment exam download count:', error);
  }
}

export async function getExamForPdfStream(examKey: string) {
  try {
    const numericId = /^\d+$/.test(examKey) ? Number(examKey) : null;
    const whereClause = numericId !== null ? eq(exams.id, numericId) : eq(exams.slug, examKey);

    const rows = await db
      .select({
        exam: exams,
        subjectName: subjects.name,
        branchName: branches.name,
        universityName: universities.name,
        facultyName: faculties.name,
        departmentName: departments.name,
      })
      .from(exams)
      .leftJoin(subjects, eq(exams.subjectId, subjects.id))
      .leftJoin(branches, eq(exams.branchId, branches.id))
      .leftJoin(universities, eq(exams.universityId, universities.id))
      .leftJoin(faculties, eq(exams.facultyId, faculties.id))
      .leftJoin(departments, eq(exams.departmentId, departments.id))
      .where(whereClause)
      .limit(1);

    if (rows.length === 0) return null;

    const row = rows[0];
    const solutions = await db
      .select()
      .from(examSolutions)
      .where(eq(examSolutions.examId, row.exam.id));

    return {
      exam: {
        ...row.exam,
        subjectName: row.subjectName ?? 'General',
        branchName: row.branchName ?? 'Toutes filieres',
        universityName: row.universityName ?? null,
        facultyName: row.facultyName ?? null,
        departmentName: row.departmentName ?? null,
      },
      solutions,
    };
  } catch (error) {
    console.error('Database error in getExamForPdfStream:', error);
    throw new Error('Unable to load exam for PDF streaming.', { cause: error });
  }
}

export async function listDocumentsForAdmin() {
  try {
    const [docRows, examRows, solRows] = await Promise.all([
      db
        .select({
          doc: documents,
          uploaderName: profiles.fullName,
          uploaderEmail: profiles.email,
        })
        .from(documents)
        .leftJoin(profiles, eq(documents.uploadedByUid, profiles.uid))
        .orderBy(desc(documents.createdAt)),
      db
        .select({
          id: exams.id,
          slug: exams.slug,
          title: exams.title,
          program: exams.program,
          year: exams.year,
          originalDocumentId: exams.originalDocumentId,
        })
        .from(exams)
        .orderBy(desc(exams.year), desc(exams.id)),
      db
        .select({
          examId: examSolutions.examId,
          isOfficial: examSolutions.isOfficial,
          solutionType: examSolutions.solutionType,
          solutionDocumentId: examSolutions.solutionDocumentId,
        })
        .from(examSolutions),
    ]);

    const examById = new Map(examRows.map((e) => [e.id, e]));
    const linksByDocId = new Map<number, { examId: number; examTitle: string; linkKind: string }[]>();

    for (const ex of examRows) {
      if (ex.originalDocumentId) {
        const list = linksByDocId.get(ex.originalDocumentId) ?? [];
        list.push({ examId: ex.id, examTitle: ex.title, linkKind: 'ORIGINAL_EXAM' });
        linksByDocId.set(ex.originalDocumentId, list);
      }
    }
    for (const sol of solRows) {
      if (sol.solutionDocumentId) {
        const ex = examById.get(sol.examId);
        const list = linksByDocId.get(sol.solutionDocumentId) ?? [];
        list.push({
          examId: sol.examId,
          examTitle: ex?.title ?? `Exam #${sol.examId}`,
          linkKind: sol.isOfficial ? 'OFFICIAL_SOLUTION' : 'AI_SOLUTION',
        });
        linksByDocId.set(sol.solutionDocumentId, list);
      }
    }

    return {
      documents: docRows.map((r) => ({
        id: r.doc.id,
        originalFilename: r.doc.originalFilename,
        mimeType: r.doc.mimeType,
        sizeBytes: r.doc.sizeBytes,
        sha256Prefix: r.doc.sha256Checksum.slice(0, 12),
        visibility: r.doc.visibility,
        uploaderName: r.uploaderName ?? 'Admin',
        uploaderEmail: r.uploaderEmail ?? '',
        createdAt: r.doc.createdAt,
        linkedTo: linksByDocId.get(r.doc.id) ?? [],
      })),
      exams: examRows.map((e) => ({
        id: e.id,
        slug: e.slug,
        title: e.title,
        program: e.program,
        year: e.year,
        hasUploadedOriginal: Boolean(e.originalDocumentId),
      })),
    };
  } catch (error) {
    console.error('Database error in listDocumentsForAdmin:', error);
    throw new Error('Unable to load admin documents list.', { cause: error });
  }
}

/**
 * Atomically deletes the document metadata row and writes the audit record inside
 * a single transaction; removes the physical PDF file only AFTER the DB commit
 * succeeds (any crash between commit and unlink is recovered by reconcileOrphanedDocumentFiles).
 */
export async function deleteDocumentForAdmin(
  docId: number,
  actorUid: string,
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
): Promise<boolean> {
  try {
    const deletedDoc = await db.transaction(async (tx) => {
      const [doc] = await tx
        .select()
        .from(documents)
        .where(eq(documents.id, docId))
        .for('update');

      if (!doc) return null;

      await tx.delete(documents).where(eq(documents.id, docId));

      await recordAuditLog(
        {
          actorUid,
          action: 'ADMIN_DELETE_DOCUMENT',
          entityType: 'document',
          entityId: String(docId),
          metadata: {
            originalFilename: doc.originalFilename,
            sizeBytes: doc.sizeBytes,
            storageKey: doc.storageKey,
          },
        },
        tx
      );

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return doc;
    });

    if (!deletedDoc) return false;

    // Physical file deletion runs strictly AFTER DB commit; orphan reconciler catches crashes here
    const targetPath = resolveConfinedPath(deletedDoc.storageKey);
    await safeUnlinkFile(targetPath);

    return true;
  } catch (error) {
    console.error('Database error in deleteDocumentForAdmin:', error);
    throw new Error('Unable to delete PDF document.', { cause: error });
  }
}

/**
 * Crash-recovery reconciliation between filesystem storage (`storage/documents`)
 * and PostgreSQL `documents`. Removes stale `.tmp` staging files and orphaned
 * `.pdf` files whose DB metadata row was rolled back or deleted, while reporting
 * any DB rows whose backing disk file is missing.
 */
export async function reconcileOrphanedDocumentFiles(options?: {
  gracePeriodMs?: number;
}): Promise<{
  removedTempFiles: string[];
  removedOrphanPdfFiles: string[];
  missingDiskFiles: string[];
}> {
  ensureStorageDir();
  const gracePeriodMs = Math.max(0, options?.gracePeriodMs ?? 5 * 60 * 1000);
  const cutoffMs = Date.now() - gracePeriodMs;

  const dbRows = await db.select({ storageKey: documents.storageKey }).from(documents);
  const knownKeys = new Set(dbRows.map((r) => r.storageKey));

  const entries = await fs.promises.readdir(STORAGE_ROOT);
  const diskPdfKeys = new Set<string>();
  const removedTempFiles: string[] = [];
  const removedOrphanPdfFiles: string[] = [];

  for (const name of entries) {
    const isTmp = SAFE_STAGING_KEY_RE.test(name);
    const isPdf = SAFE_STORAGE_KEY_RE.test(name);
    if (!isTmp && !isPdf) continue;

    const fullPath = isTmp ? resolveConfinedStagingPath(name) : resolveConfinedPath(name);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(fullPath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const pastGracePeriod = gracePeriodMs === 0 || stat.mtimeMs <= cutoffMs;

    if (isTmp) {
      if (pastGracePeriod) {
        await safeUnlinkFile(fullPath);
        removedTempFiles.push(name);
      }
      continue;
    }

    diskPdfKeys.add(name);
    if (!knownKeys.has(name) && pastGracePeriod) {
      await safeUnlinkFile(fullPath);
      removedOrphanPdfFiles.push(name);
    }
  }

  const missingDiskFiles: string[] = [];
  for (const key of knownKeys) {
    if (!diskPdfKeys.has(key)) {
      missingDiskFiles.push(key);
    }
  }

  return {
    removedTempFiles,
    removedOrphanPdfFiles,
    missingDiskFiles,
  };
}

// ============================================================================
// STANDARDS-COMPLIANT %PDF-1.4 BINARY GENERATOR FOR ARCHIVE SHEETS
// ============================================================================

function toPdfAscii(input: string): string {
  const normalized = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return normalized
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLines(text: string, maxChars: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function generateOfficialExamPdfBuffer(
  detail: NonNullable<Awaited<ReturnType<typeof getExamForPdfStream>>>,
  kind: 'exam' | 'official_solution' | 'ai_solution'
): Buffer {
  const { exam, solutions } = detail;
  const officialSol = solutions.find((s) => s.isOfficial || s.solutionType === 'OFFICIAL_MINISTRY');
  const aiSol = solutions.find((s) => !s.isOfficial || s.solutionType === 'AI_GENERATED');

  const isOfficialSol = kind === 'official_solution';
  const isAiSol = kind === 'ai_solution';

  const headerTitle = isOfficialSol
    ? 'CORRIGE TYPE OFFICIEL — MINISTERE / ONEC (VERIFIE)'
    : isAiSol
      ? 'GUIDE PEDAGOGIQUE GENERE PAR IA (DISTINCT DU CORRIGE OFFICIEL)'
      : 'SUJET D EXAMEN OFFICIEL — ARCHIVE ALGERIENNE FAHAMNI';

  const accentRgb = isOfficialSol
    ? '0.00 0.42 0.35' // Emerald #006b58
    : isAiSol
      ? '0.25 0.28 0.72' // Indigo AI distinction
      : '0.00 0.25 0.69'; // Cobalt #0041b1

  const durationHrs = `${Math.floor(exam.durationMinutes / 60)}h${
    exam.durationMinutes % 60 > 0 ? String(exam.durationMinutes % 60).padStart(2, '0') : '00'
  }`;

  const bodyLines: { text: string; bold?: boolean; size?: number; color?: string; gap?: number }[] = [
    { text: exam.title, bold: true, size: 15, color: '0.06 0.10 0.22', gap: 18 },
    {
      text: `Programme: ${exam.program} ${exam.year}  |  Session: ${exam.sessionLabel}  |  Statut: ${exam.verificationStatus}`,
      bold: false,
      size: 10,
      color: '0.28 0.33 0.42',
      gap: 15,
    },
    {
      text: `Matiere: ${exam.subjectName}  |  Filiere: ${exam.branchName}  |  Coefficient: ${exam.coeff}  |  Duree: ${durationHrs}`,
      bold: false,
      size: 10,
      color: '0.28 0.33 0.42',
      gap: 15,
    },
  ];

  if (exam.universityName) {
    bodyLines.push({
      text: `Universite: ${exam.universityName}${exam.facultyName ? ` — ${exam.facultyName}` : ''}`,
      bold: false,
      size: 10,
      color: '0.20 0.26 0.38',
      gap: 14,
    });
    if (exam.departmentName || exam.specialty || exam.semester) {
      bodyLines.push({
        text: `Departement: ${exam.departmentName || '-'}  |  Specialite: ${exam.specialty || '-'}  |  Semestre: ${exam.semester || '-'}`,
        bold: false,
        size: 10,
        color: '0.20 0.26 0.38',
        gap: 16,
      });
    }
  }

  bodyLines.push({
    text: `Source officielle: ${exam.source}`,
    bold: true,
    size: 9.5,
    color: accentRgb,
    gap: 20,
  });

  const topics = Array.isArray(exam.topicsJson) ? exam.topicsJson : [];
  if (topics.length > 0) {
    bodyLines.push({ text: 'NOTIONS ET CHAPITRES EVALUES', bold: true, size: 11, color: accentRgb, gap: 15 });
    for (const topicLine of wrapLines(topics.join('  •  '), 82)) {
      bodyLines.push({ text: topicLine, size: 10, color: '0.15 0.18 0.26', gap: 14 });
    }
    bodyLines.push({ text: '', size: 8, gap: 8 });
  }

  if (isOfficialSol) {
    bodyLines.push({
      text: '1. BAREME OFFICIEL ET SYNTHESE DU CORRIGE MINISTERE / ONEC',
      bold: true,
      size: 11.5,
      color: accentRgb,
      gap: 16,
    });
    const summary =
      officialSol?.summaryText ||
      'Corrige officiel structure selon le bareme national ONEC (precision 0.25 point par etape de demonstration).';
    for (const line of wrapLines(summary, 82)) {
      bodyLines.push({ text: line, size: 10.5, color: '0.10 0.14 0.22', gap: 15 });
    }
    bodyLines.push({ text: '', size: 8, gap: 10 });
    bodyLines.push({
      text: '2. CRITERES DE NOTATION EXIGES PAR LES CORRECTEURS',
      bold: true,
      size: 11,
      color: accentRgb,
      gap: 15,
    });
    const criteria = [
      '- Enoncer explicitement les hypotheses avant d appliquer un theoreme (TVI, recurrence, lois de Newton, etc.).',
      '- Presenter les calculs intermediaires clairs et encadrer le resultat final avec les unites SI exactes.',
      '- Pour les etudes de fonctions : domaine de definition, limites aux bornes, derivee, signe et tableau complet.',
      '- Toute methode scientifiquement rigoureuse et justifiee est acceptee par le bareme officiel.',
    ];
    for (const item of criteria) {
      for (const line of wrapLines(item, 82)) {
        bodyLines.push({ text: line, size: 10, color: '0.18 0.22 0.30', gap: 14 });
      }
    }
  } else if (isAiSol) {
    bodyLines.push({
      text: 'AVERTISSEMENT : CONTENU PEDAGOGIQUE GENERE PAR IA FAHAMNI',
      bold: true,
      size: 11,
      color: accentRgb,
      gap: 15,
    });
    const aiSummary =
      aiSol?.summaryText ||
      'Explication pedagogique detaillee par l intelligence artificielle FAHAMNI pour accompagner votre revision. Ce document est clairement distingue du corrige officiel du ministere.';
    for (const line of wrapLines(aiSummary, 82)) {
      bodyLines.push({ text: line, size: 10.5, color: '0.12 0.16 0.26', gap: 15 });
    }
    bodyLines.push({ text: '', size: 8, gap: 10 });
    bodyLines.push({
      text: 'STRATEGIE DE REVISION RECOMMANDEE PAR FAHAMNI AI',
      bold: true,
      size: 11,
      color: accentRgb,
      gap: 15,
    });
    const tips = [
      '1. Lisez integralement l enonce pendant 10 minutes avant de commencer la redaction.',
      '2. Reperez les questions independantes afin de securiser les points rapides du bareme.',
      '3. Utilisez l Inspecteur AI dans le lecteur Cote-a-Cote pour verifier chaque etape et eviter les pieges classiques.',
    ];
    for (const tip of tips) {
      for (const line of wrapLines(tip, 82)) {
        bodyLines.push({ text: line, size: 10, color: '0.18 0.22 0.30', gap: 14 });
      }
    }
  } else {
    bodyLines.push({
      text: 'CONSIGNES OFFICIELLES DE L EPREUVE',
      bold: true,
      size: 11.5,
      color: accentRgb,
      gap: 16,
    });
    const instructions = [
      `Le candidat doit traiter l ensemble des exercices du sujet dans la duree impartie (${durationHrs}).`,
      'La qualite de la redaction, la clarte des justifications mathematiques/scientifiques et la precision des unites sont evaluees.',
      'Les calculatrices non programmables sont autorisees conformement aux directives officielles.',
    ];
    for (const inst of instructions) {
      for (const line of wrapLines(inst, 82)) {
        bodyLines.push({ text: `- ${line}`, size: 10, color: '0.15 0.19 0.28', gap: 14 });
      }
    }
    bodyLines.push({ text: '', size: 8, gap: 12 });
    bodyLines.push({
      text: 'STRUCTURE DES EXERCICES DU SUJET',
      bold: true,
      size: 11.5,
      color: accentRgb,
      gap: 16,
    });
    const topicList = topics.length > 0 ? topics : ['Exercice 1 — Fondamentaux', 'Exercice 2 — Analyse', 'Exercice 3 — Synthese'];
    topicList.forEach((topic, idx) => {
      bodyLines.push({
        text: `Exercice ${idx + 1} : ${topic}`,
        bold: true,
        size: 10.5,
        color: '0.08 0.12 0.24',
        gap: 15,
      });
      bodyLines.push({
        text: `Traiter les questions d analyse, de demonstration et d application portant sur : ${topic}. Justifier chaque resultat.`,
        size: 9.5,
        color: '0.26 0.30 0.38',
        gap: 16,
      });
    });
  }

  // Build PDF content stream (A4: 595 x 842 pt)
  const ops: string[] = [];
  // Top official header box
  ops.push(`${accentRgb} rg`);
  ops.push('42 752 511 56 re f');
  ops.push('1 1 1 rg');
  ops.push('BT /F2 10 Tf 56 788 Td (REPUBLIQUE ALGERIENNE DEMOCRATIQUE ET POPULAIRE — FAHAMNI) Tj ET');
  ops.push(`BT /F2 11 Tf 56 768 Td (${toPdfAscii(headerTitle)}) Tj ET`);

  // Subtle metadata divider line
  ops.push('0.86 0.89 0.95 RG 1 w 42 738 m 553 738 l S');

  let y = 716;
  for (const item of bodyLines) {
    if (y < 76) break;
    if (item.text) {
      const font = item.bold ? '/F2' : '/F1';
      const size = item.size ?? 10;
      const color = item.color ?? '0.1 0.12 0.2';
      ops.push(`${color} rg`);
      ops.push(`BT ${font} ${size} Tf 48 ${y} Td (${toPdfAscii(item.text)}) Tj ET`);
    }
    y -= item.gap ?? 14;
  }

  // Footer
  ops.push('0.86 0.89 0.95 RG 0.8 w 42 54 m 553 54 l S');
  ops.push('0.40 0.45 0.54 rg');
  ops.push(
    `BT /F1 8.5 Tf 48 38 Td (${toPdfAscii(`FAHAMNI Digital Exam Archive | Ref: ${exam.slug} | Verification: ${exam.verificationStatus}`)}) Tj ET`
  );
  ops.push('BT /F2 8.5 Tf 508 38 Td (Page 1 / 1) Tj ET');

  const streamData = ops.join('\n');
  const streamByteLen = Buffer.byteLength(streamData, 'latin1');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamByteLen} >>\nstream\n${streamData}\nendstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const chunks: Buffer[] = [Buffer.from(header, 'latin1')];
  const offsets: number[] = [0];
  let currentOffset = chunks[0].length;

  for (const obj of objects) {
    offsets.push(currentOffset);
    const buf = Buffer.from(obj, 'latin1');
    chunks.push(buf);
    currentOffset += buf.length;
  }

  const xrefStart = currentOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'latin1'));

  return Buffer.concat(chunks);
}
