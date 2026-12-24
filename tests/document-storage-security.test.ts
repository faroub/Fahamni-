import './helpers/force-test-db.ts';
import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { setupIsolatedQaDatabase } from '../scripts/qa-db-setup.ts';
import { z } from 'zod';
import { db } from '../src/db/index.ts';
import {
  aiConversations,
  auditLogs,
  documents,
  exams,
  examSolutions,
  profiles,
  studentProfiles,
  subjects,
} from '../src/db/schema.ts';
import {
  applyPdfSecurityHeaders,
  buildSafeContentDisposition,
  decodeAndValidatePdfBase64,
  deleteDocumentForAdmin,
  DocumentStorageError,
  generateOfficialExamPdfBuffer,
  getDocumentBinaryForUser,
  getDocumentStorageRoot,
  getDocumentStreamForUser,
  getExamForPdfStream,
  incrementExamDownloadCount,
  linkPdfToExam,
  MAX_PDF_BASE64_CHARS,
  MAX_PDF_BYTES,
  reconcileOrphanedDocumentFiles,
  resolveConfinedPath,
  sanitizePdfFilename,
  saveValidatedPdfDocument,
  uploadAndLinkExamPdf,
  verifyDocumentStorageWritable,
} from '../src/db/documents.ts';
import { validateStartupEnvironment } from '../src/lib/envConfig.ts';
import { createConversation, getConversationForPdfExport } from '../src/db/tutor.ts';
import { generateTutorConversationPdfBuffer } from '../src/services/tutorPdfExportService.ts';
import {
  AuthRequest,
  createRequireAuthMiddleware,
  requireAdmin,
  requireSensitiveAdminAction,
} from '../src/middleware/auth.ts';
import { getOrCreateUserAccount, HydratedUserAccount, recordAuditLog } from '../src/db/users.ts';
import {
  ArchiveSyncError,
  isPrivateOrReservedIp,
  normalizeAndValidateCloudUrl,
  parseArchiveManifest,
  safeFetchCloudBuffer,
  syncExamArchiveFromManifest,
} from '../src/services/examArchiveSyncService.ts';

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];
const createdUids: string[] = [];
const createdExamIds: number[] = [];
const createdDocumentIds: number[] = [];
const createdConvIds: number[] = [];
const createdDiskPaths: string[] = [];

async function runTest(name: string, fn: () => Promise<string>) {
  try {
    const details = await fn();
    results.push({ name, passed: true, details });
    console.log(`PASS: ${name} — ${details}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, details: msg });
    console.error(`FAIL: ${name} — ${msg}`);
    throw err;
  }
}

function makeDecodedToken(overrides: Partial<DecodedIdToken> & { uid: string }): DecodedIdToken {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    aud: 'fahamni-test-project',
    auth_time: nowSec - 10,
    exp: nowSec + 3600,
    firebase: { identities: {}, sign_in_provider: 'google.com' },
    iat: nowSec - 5,
    iss: 'https://securetoken.google.com/fahamni-test-project',
    sub: overrides.uid,
    email_verified: true,
    ...overrides,
  };
}

async function createEphemeralAccount(options?: {
  role?: 'STUDENT' | 'ADMIN';
}): Promise<{ token: string; account: HydratedUserAccount; decoded: DecodedIdToken }> {
  const uid = `docsec-${crypto.randomUUID()}`;
  const email = `${uid}@fahamni.test`;
  createdUids.push(uid);

  await db.insert(profiles).values({
    uid,
    email,
    fullName: options?.role === 'ADMIN' ? 'Doc Security Admin' : 'Doc Security Student',
    role: options?.role ?? 'STUDENT',
    isActive: true,
  });

  await db.insert(studentProfiles).values({
    profileUid: uid,
    planTier: 'FREE',
    creditsDzd: 0,
  });

  const account = await getOrCreateUserAccount({
    uid,
    email,
    emailVerified: true,
    displayName: options?.role === 'ADMIN' ? 'Doc Security Admin' : 'Doc Security Student',
  });

  const decoded = makeDecodedToken({ uid, email });
  return { token: `tok-${uid}`, account, decoded };
}

function makeValidPdfBuffer(label = 'FAHAMNI Document Storage Security Test'): Buffer {
  const clean = label.replace(/[()\\]/g, '');
  const content = `BT /F1 12 Tf 48 760 Td (${clean}) Tj ET`;
  const pdf = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >> endobj',
    `4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj`,
    'trailer << /Root 1 0 R >>',
    '%%EOF',
  ].join('\n');
  return Buffer.from(pdf, 'utf8');
}

function makeValidPdfBase64(label?: string): string {
  return makeValidPdfBuffer(label).toString('base64');
}

async function getAnySubjectId(): Promise<number> {
  const [row] = await db.select({ id: subjects.id }).from(subjects).limit(1);
  if (!row) throw new Error('Seeded subject required for tests.');
  return row.id;
}

const adminPdfUploadSchema = z
  .object({
    filename: z.string().trim().min(1, 'Filename is required.').max(180),
    fileBase64: z
      .string()
      .min(40, 'PDF payload is missing or empty.')
      .max(MAX_PDF_BASE64_CHARS + 128, 'PDF exceeds the maximum allowed size of 12 MB.'),
    target: z.enum(['ORIGINAL_EXAM', 'OFFICIAL_SOLUTION', 'AI_SOLUTION']),
    visibility: z.enum(['PUBLIC', 'AUTHENTICATED', 'PRIVATE']).optional().default('AUTHENTICATED'),
  })
  .strict();

interface TestHarness {
  baseUrl: string;
  tokenMap: Map<string, DecodedIdToken | Error>;
  close: () => Promise<void>;
}

async function startDocumentTestServer(): Promise<TestHarness> {
  const tokenMap = new Map<string, DecodedIdToken | Error>();
  const app = express();

  app.use('/api/admin/exams/:examId/upload-pdf', express.json({ limit: '17mb' }));
  app.use(express.json({ limit: '14mb' }));

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!err) return next();
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : typeof (err as { statusCode?: unknown })?.statusCode === 'number'
            ? (err as { statusCode: number }).statusCode
            : 500;
      const errType = (err as { type?: unknown })?.type;
      if (errType === 'entity.too.large' || status === 413) {
        return res.status(413).json({ error: 'Request payload is too large.', code: 'PDF_TOO_LARGE' });
      }
      if (errType === 'entity.parse.failed' || status === 400) {
        return res.status(400).json({ error: 'Malformed JSON request body.', code: 'INVALID_JSON' });
      }
      return res.status(500).json({ error: 'Internal server error.' });
    }
  );

  const verifyIdToken = async (token: string) => {
    const entry = tokenMap.get(token);
    if (!entry) {
      const err = new Error('Unknown token') as Error & { code?: string };
      err.code = 'auth/argument-error';
      throw err;
    }
    if (entry instanceof Error) throw entry;
    return entry;
  };

  const requireAuth = createRequireAuthMiddleware({ verifyIdToken });
  const optionalAuth = createRequireAuthMiddleware({ verifyIdToken, optional: true });

  const pipeConfinedPdfStream = (
    res: express.Response,
    streamFactory: () => NodeJS.ReadableStream
  ) => {
    const stream = streamFactory();
    let closed = false;
    const onClose = () => {
      closed = true;
      if (!res.writableEnded && 'destroy' in stream && typeof (stream as { destroy?: () => void }).destroy === 'function') {
        (stream as { destroy: () => void }).destroy();
      }
    };
    res.on('close', onClose);
    stream.on('error', (err) => {
      res.off('close', onClose);
      if (closed) return;
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to stream PDF document.' });
      } else {
        res.destroy(err instanceof Error ? err : undefined);
      }
    });
    stream.on('end', () => res.off('close', onClose));
    stream.pipe(res);
  };

  app.get('/api/admin/documents', requireAuth, requireAdmin, async (_req, res) => {
    return res.json({ documents: [] });
  });

  app.get('/api/exams/:examKey/pdf', requireAuth, async (req: AuthRequest, res) => {
    try {
      const examKey = String(req.params.examKey || '').trim();
      const rawKind = typeof req.query.kind === 'string' ? req.query.kind : 'exam';
      const kind: 'exam' | 'official_solution' | 'ai_solution' =
        rawKind === 'official_solution' || rawKind === 'ai_solution' ? rawKind : 'exam';
      const isDownload = req.query.download === '1' || req.query.download === 'true';

      const detail = await getExamForPdfStream(examKey);
      if (!detail) return res.status(404).json({ error: 'Exam not found.' });
      if (detail.exam.publicationStatus !== 'PUBLISHED' && req.account!.role !== 'ADMIN') {
        return res.status(403).json({ error: 'This exam is not published.' });
      }

      let linkedDocId: number | null = null;
      if (kind === 'exam') linkedDocId = detail.exam.originalDocumentId ?? null;
      else if (kind === 'official_solution') {
        linkedDocId =
          detail.solutions.find((s) => s.isOfficial || s.solutionType === 'OFFICIAL_MINISTRY')
            ?.solutionDocumentId ?? null;
      } else {
        linkedDocId =
          detail.solutions.find((s) => !s.isOfficial || s.solutionType === 'AI_GENERATED')
            ?.solutionDocumentId ?? null;
      }

      if (linkedDocId) {
        const storedStream = await getDocumentStreamForUser(linkedDocId, req.account!);
        if (storedStream) {
          if (isDownload) await incrementExamDownloadCount(detail.exam.id);
          applyPdfSecurityHeaders(res, {
            disposition: isDownload ? 'attachment' : 'inline',
            filename: storedStream.doc.originalFilename,
            contentLength: storedStream.sizeBytes,
            cacheMode: 'no-store',
            pdfSource: 'uploaded',
          });
          return pipeConfinedPdfStream(res, storedStream.createReadStream);
        }
      }

      const pdfBuffer = generateOfficialExamPdfBuffer(detail, kind);
      const downloadFilename = sanitizePdfFilename(`${detail.exam.slug}-${kind}.pdf`);
      if (isDownload) await incrementExamDownloadCount(detail.exam.id);
      applyPdfSecurityHeaders(res, {
        disposition: isDownload ? 'attachment' : 'inline',
        filename: downloadFilename,
        contentLength: pdfBuffer.length,
        cacheMode: 'no-store',
        pdfSource: 'generated',
      });
      return res.send(pdfBuffer);
    } catch (error) {
      if (error instanceof DocumentStorageError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: 'Unable to stream exam PDF.' });
    }
  });

  app.get('/api/documents/:docId', optionalAuth, async (req: AuthRequest, res) => {
    const docId = Number(req.params.docId);
    if (!Number.isInteger(docId) || docId <= 0) {
      return res.status(400).json({ error: 'Invalid document ID.' });
    }
    try {
      const result = await getDocumentStreamForUser(docId, req.account ?? null);
      if (!result) return res.status(404).json({ error: 'Document not found.' });
      const isDownload = req.query.download === '1' || req.query.download === 'true';
      applyPdfSecurityHeaders(res, {
        disposition: isDownload ? 'attachment' : 'inline',
        filename: result.doc.originalFilename,
        contentLength: result.sizeBytes,
        cacheMode: result.cacheMode,
      });
      return pipeConfinedPdfStream(res, result.createReadStream);
    } catch (error) {
      if (error instanceof DocumentStorageError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      return res.status(500).json({ error: 'Unable to retrieve document.' });
    }
  });

  app.post(
    '/api/admin/exams/:examId/upload-pdf',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_UPLOAD_EXAM_PDF'),
    async (req: AuthRequest, res) => {
      const examId = Number(req.params.examId);
      if (!Number.isInteger(examId) || examId <= 0) {
        return res.status(400).json({ error: 'Invalid exam ID.' });
      }
      const parsed = adminPdfUploadSchema.safeParse(req.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        const isTooBig = firstIssue?.code === 'too_big' && firstIssue.path?.includes('fileBase64');
        return res.status(isTooBig ? 413 : 400).json({
          error: firstIssue?.message || 'Invalid PDF upload payload.',
        });
      }
      try {
        const { document: doc, link, idempotentReplay } = await uploadAndLinkExamPdf({
          examId,
          target: parsed.data.target,
          fileBase64: parsed.data.fileBase64,
          originalFilename: parsed.data.filename,
          actorUid: req.account!.uid,
          visibility: parsed.data.visibility,
          idempotencyKey:
            typeof req.headers['idempotency-key'] === 'string'
              ? req.headers['idempotency-key']
              : null,
        });
        return res.status(idempotentReplay ? 200 : 201).json({ document: doc, link, idempotentReplay });
      } catch (error) {
        if (error instanceof DocumentStorageError) {
          if (error.statusCode === 400 || error.statusCode === 413) {
            void recordAuditLog({
              actorUid: req.account!.uid,
              action: 'ADMIN_UPLOAD_PDF_REJECTED',
              entityType: 'exam_document',
              entityId: String(examId),
              metadata: { code: error.code, reason: error.message },
            });
          }
          return res.status(error.statusCode).json({ error: error.message, code: error.code });
        }
        return res.status(500).json({ error: 'Failed to upload PDF.' });
      }
    }
  );

  app.delete(
    '/api/admin/documents/:docId',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_DELETE_DOCUMENT'),
    async (req: AuthRequest, res) => {
      const docId = Number(req.params.docId);
      if (!Number.isInteger(docId) || docId <= 0) {
        return res.status(400).json({ error: 'Invalid document ID.' });
      }
      const deleted = await deleteDocumentForAdmin(docId, req.account!.uid);
      if (!deleted) return res.status(404).json({ error: 'Document not found.' });
      return res.json({ deleted: true, docId });
    }
  );

  app.post(
    '/api/admin/documents/reconcile',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_RECONCILE_DOCUMENTS'),
    async (req: AuthRequest, res) => {
      const result = await reconcileOrphanedDocumentFiles({
        gracePeriodMs: 0,
        actorUid: req.account!.uid,
      });
      return res.json(result);
    }
  );

  app.get('/api/tutor/conversations/:id/export-pdf', requireAuth, async (req: AuthRequest, res) => {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }
    const data = await getConversationForPdfExport(req.account!.uid, convId);
    if (!data) return res.status(404).json({ error: 'Conversation not found.' });
    const pdfBuffer = await generateTutorConversationPdfBuffer({
      account: req.account!,
      conversation: data.conversation,
      messages: data.messages,
    });
    const downloadName = sanitizePdfFilename(
      `fahamni-tutor-${data.conversation.subjectName}-${data.conversation.title}`
    );
    applyPdfSecurityHeaders(res, {
      disposition: 'attachment',
      filename: downloadName,
      contentLength: pdfBuffer.length,
      cacheMode: 'no-store',
    });
    return res.send(pdfBuffer);
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to start test HTTP server.');
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    tokenMap,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function cleanup() {
  for (const p of createdDiskPaths) {
    try {
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink() || st.isFile()) fs.unlinkSync(p);
    } catch {
      // ignore
    }
  }
  if (createdDocumentIds.length > 0) {
    await db.delete(documents).where(inArray(documents.id, createdDocumentIds));
  }
  if (createdExamIds.length > 0) {
    await db.delete(exams).where(inArray(exams.id, createdExamIds));
  }
  if (createdConvIds.length > 0) {
    await db.delete(aiConversations).where(inArray(aiConversations.id, createdConvIds));
  }
  if (createdUids.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.actorUid, createdUids));
    await db.delete(profiles).where(inArray(profiles.uid, createdUids));
  }
}

async function main() {
  await setupIsolatedQaDatabase();

  // Defense in depth: refuse to run against any database that is not a *_test DB.
  const dbNameRes = await db.execute(sql`SELECT current_database() AS db_name`);
  const dbName = String(((dbNameRes.rows as Array<{ db_name?: string }>)[0]?.db_name) ?? '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run document storage security tests against non-test database "${dbName}".`
    );
  }

  console.log('=== TASK 09: Document Storage & PDF Delivery Security Suite ===\n');
  let harness: TestHarness | null = null;

  try {
    const subjectId = await getAnySubjectId();
    harness = await startDocumentTestServer();

    const admin = await createEphemeralAccount({ role: 'ADMIN' });
    const studentA = await createEphemeralAccount({ role: 'STUDENT' });
    const studentB = await createEphemeralAccount({ role: 'STUDENT' });
    harness.tokenMap.set(admin.token, admin.decoded);
    harness.tokenMap.set(studentA.token, studentA.decoded);
    harness.tokenMap.set(studentB.token, studentB.decoded);

    // 1. Path traversal & symlink confinement
    await runTest('1. Storage path confinement blocks traversal & symlink escapes', async () => {
      const badKeys = [
        '../etc/passwd',
        '..\\..\\Windows\\system.ini',
        '%2e%2e%2fsecret.pdf',
        'subdir/deadbeef-deadbeef-deadbeef.pdf',
        'deadbeef-deadbeef-deadbeef.pdf\0.png',
        '.hidden.pdf',
        '',
      ];
      for (const key of badKeys) {
        assert.throws(() => resolveConfinedPath(key), DocumentStorageError);
      }

      const validKey = `${crypto.randomUUID()}.pdf`;
      const confined = resolveConfinedPath(validKey);
      const storageRoot = getDocumentStorageRoot();
      assert.equal(path.dirname(confined), storageRoot);

      // Plant a symlink inside storage/documents pointing outside to an external target
      const externalTarget = path.join(os.tmpdir(), `fahamni-ext-${crypto.randomUUID()}.pdf`);
      fs.writeFileSync(externalTarget, makeValidPdfBuffer('External Target'));
      createdDiskPaths.push(externalTarget);

      const symlinkKey = `${crypto.randomUUID()}.pdf`;
      const symlinkPath = resolveConfinedPath(symlinkKey);
      fs.symlinkSync(externalTarget, symlinkPath);
      createdDiskPaths.push(symlinkPath);

      const [symDoc] = await db
        .insert(documents)
        .values({
          storageKey: symlinkKey,
          originalFilename: 'symlink-escape.pdf',
          mimeType: 'application/pdf',
          sizeBytes: fs.statSync(externalTarget).size,
          sha256Checksum: crypto.createHash('sha256').update(fs.readFileSync(externalTarget)).digest('hex'),
          uploadedByUid: admin.account.uid,
          visibility: 'PUBLIC',
        })
        .returning();
      createdDocumentIds.push(symDoc.id);

      await assert.rejects(
        getDocumentStreamForUser(symDoc.id, admin.account),
        (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_INTEGRITY_ERROR'
      );
      await assert.rejects(
        getDocumentBinaryForUser(symDoc.id, admin.account),
        (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_INTEGRITY_ERROR'
      );

      // Reconciler must unlink the symlink without touching the external target file
      const recon = await reconcileOrphanedDocumentFiles({ gracePeriodMs: 0 });
      assert.ok(recon.removedSymlinks.includes(symlinkKey), 'Reconciler must remove planted symlink');
      assert.equal(fs.existsSync(symlinkPath), false, 'Symlink itself must be removed');
      assert.equal(fs.existsSync(externalTarget), true, 'External symlink target must NEVER be deleted');

      return `${badKeys.length} traversal patterns + symlink escape blocked & safely cleaned`;
    });

    // 2. PDF signature, malformed structure & active-content rejection
    await runTest('2. PDF validation rejects spoofed files, malformed PDFs & active exploit actions', async () => {
      // Spoofed PNG, HTML, EXE wrapped as data:application/pdf
      const pngFake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
      const htmlFake = Buffer.from('<html><body><script>alert(1)</script></body></html>');
      const exeFake = Buffer.from('MZ\x90\x00This program cannot be run in DOS mode');
      for (const fake of [pngFake, htmlFake, exeFake]) {
        assert.throws(
          () => decodeAndValidatePdfBase64(`data:application/pdf;base64,${fake.toString('base64')}`),
          DocumentStorageError
        );
      }

      // Wrong data URL MIME even with PDF bytes
      assert.throws(
        () => decodeAndValidatePdfBase64(`data:text/html;base64,${makeValidPdfBase64()}`),
        DocumentStorageError
      );

      // Non-canonical / malformed Base64
      assert.throws(() => decodeAndValidatePdfBase64('not!valid!base64==='), DocumentStorageError);

      // Malformed / truncated PDF (missing obj/endobj or missing %%EOF)
      const noObjects = Buffer.from('%PDF-1.4\njust plain text without objects\n%%EOF\n');
      const noEof = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n');
      const polyglotTrail = Buffer.concat([
        makeValidPdfBuffer(),
        Buffer.from('\n<script>alert(1)</script>'),
      ]);
      for (const badPdf of [noObjects, noEof, polyglotTrail]) {
        assert.throws(() => decodeAndValidatePdfBase64(badPdf.toString('base64')), DocumentStorageError);
      }

      // Dangerous active PDF triggers
      const dangerousTokens = [
        '/JavaScript (app.alert(1))',
        '/JS (app.alert(1))',
        '/OpenAction << /S /JavaScript >>',
        '/AA << /O << /S /Launch >> >>',
        '/Launch /Win << /F (cmd.exe) >>',
        '/RichMedia 9 0 R',
        '/XFA 10 0 R',
        '/EmbeddedFiles << /Names [] >>',
        '/SubmitForm (https://evil.example)',
        '/ImportData (https://evil.example)',
      ];
      for (const token of dangerousTokens) {
        const maliciousPdf = [
          '%PDF-1.4',
          `1 0 obj << /Type /Catalog /Pages 2 0 R ${token} >> endobj`,
          '2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj',
          '%%EOF',
        ].join('\n');
        assert.throws(
          () => decodeAndValidatePdfBase64(Buffer.from(maliciousPdf).toString('base64')),
          (err: unknown) => err instanceof DocumentStorageError && err.code === 'UNSAFE_PDF_ACTIVE_CONTENT'
        );
      }

      // Valid generated exam PDF & tutor export PDF pass validation cleanly
      const validDecoded = decodeAndValidatePdfBase64(makeValidPdfBase64('Genuine ONEC PDF'));
      assert.ok(validDecoded.buffer.length > 32 && validDecoded.sha256Checksum.length === 64);

      return 'Spoofed signatures, malformed/polyglot PDFs, bad Base64 & 10 active exploit vectors rejected';
    });

    // 3. Oversized payload rejection
    await runTest('3. Oversized PDF (>12 MB) rejected with 413 and zero DB/disk artifacts', async () => {
      const storageRoot = getDocumentStorageRoot();
      const beforeFiles = new Set(fs.readdirSync(storageRoot));

      const oversizedBuf = Buffer.concat([
        Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n'),
        Buffer.alloc(MAX_PDF_BYTES + 1024, 0x20),
        Buffer.from('\n%%EOF'),
      ]);
      assert.throws(
        () => decodeAndValidatePdfBase64(oversizedBuf.toString('base64')),
        (err: unknown) => err instanceof DocumentStorageError && err.statusCode === 413
      );

      // Test live HTTP 413 rejection on admin upload endpoint
      const [pubExam] = await db
        .insert(exams)
        .values({
          slug: `docsec-oversize-${crypto.randomUUID().slice(0, 8)}`,
          title: 'Oversize Test Exam',
          program: 'BAC',
          year: 2026,
          subjectId,
          publicationStatus: 'PUBLISHED',
        })
        .returning();
      createdExamIds.push(pubExam.id);

      const uploadResp = await fetch(
        `${harness!.baseUrl}/api/admin/exams/${pubExam.id}/upload-pdf`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${admin.token}`,
            'Content-Type': 'application/json',
            'X-Admin-Confirm': 'ADMIN_UPLOAD_EXAM_PDF',
          },
          body: JSON.stringify({
            filename: 'huge-exam.pdf',
            fileBase64: oversizedBuf.toString('base64'),
            target: 'ORIGINAL_EXAM',
            visibility: 'AUTHENTICATED',
          }),
        }
      );
      assert.equal(uploadResp.status, 413, 'Oversized upload must return 413 Payload Too Large');

      const afterFiles = new Set(fs.readdirSync(storageRoot));
      const leaked = [...afterFiles].filter((f) => !beforeFiles.has(f));
      assert.equal(leaked.length, 0, 'No staging or final disk files may remain after oversized rejection');

      return '12 MB+ decoded & encoded payloads rejected with 413 and zero disk leaks';
    });

    // 4. Visibility access control (PUBLIC, AUTHENTICATED, PRIVATE) + unrelated user blocking + caching + streaming
    await runTest('4. PUBLIC, AUTHENTICATED & PRIVATE visibility, private isolation, no-store cache & streaming', async () => {
      const [publishedExam] = await db
        .insert(exams)
        .values({
          slug: `docsec-pub-${crypto.randomUUID().slice(0, 8)}`,
          title: 'Published Archive Exam',
          program: 'BAC',
          year: 2026,
          subjectId,
          publicationStatus: 'PUBLISHED',
        })
        .returning();
      createdExamIds.push(publishedExam.id);

      const [draftExam] = await db
        .insert(exams)
        .values({
          slug: `docsec-draft-${crypto.randomUUID().slice(0, 8)}`,
          title: 'Draft Archive Exam',
          program: 'BAC',
          year: 2026,
          subjectId,
          publicationStatus: 'DRAFT',
        })
        .returning();
      createdExamIds.push(draftExam.id);

      const publicDoc = await saveValidatedPdfDocument({
        fileBase64: makeValidPdfBase64('Public Standalone Sheet'),
        originalFilename: 'public-guide.pdf',
        uploadedByUid: admin.account.uid,
        visibility: 'PUBLIC',
        recordAudit: true,
      });
      createdDocumentIds.push(publicDoc.id);
      createdDiskPaths.push(resolveConfinedPath(publicDoc.storageKey));

      const authUpload = await uploadAndLinkExamPdf({
        examId: publishedExam.id,
        target: 'ORIGINAL_EXAM',
        fileBase64: makeValidPdfBase64('Authenticated Exam Subject'),
        originalFilename: 'bac-math-2026.pdf',
        actorUid: admin.account.uid,
        visibility: 'AUTHENTICATED',
      });
      createdDocumentIds.push(authUpload.document.id);
      createdDiskPaths.push(resolveConfinedPath(authUpload.document.storageKey));

      // Student A owns a PRIVATE document; also link a PRIVATE solution to publishedExam
      const privateStudentDoc = await saveValidatedPdfDocument({
        fileBase64: makeValidPdfBase64('Student A Private Notes'),
        originalFilename: 'student-a-private.pdf',
        uploadedByUid: studentA.account.uid,
        visibility: 'PRIVATE',
      });
      createdDocumentIds.push(privateStudentDoc.id);
      createdDiskPaths.push(resolveConfinedPath(privateStudentDoc.storageKey));

      const privateAdminSol = await uploadAndLinkExamPdf({
        examId: publishedExam.id,
        target: 'OFFICIAL_SOLUTION',
        fileBase64: makeValidPdfBase64('Admin Private Draft Correction'),
        originalFilename: 'private-correction.pdf',
        actorUid: admin.account.uid,
        visibility: 'PRIVATE',
      });
      createdDocumentIds.push(privateAdminSol.document.id);
      createdDiskPaths.push(resolveConfinedPath(privateAdminSol.document.storageKey));

      const draftDoc = await uploadAndLinkExamPdf({
        examId: draftExam.id,
        target: 'ORIGINAL_EXAM',
        fileBase64: makeValidPdfBase64('Draft Exam Exclusive PDF'),
        originalFilename: 'draft-secret.pdf',
        actorUid: admin.account.uid,
        visibility: 'PUBLIC', // even if marked PUBLIC, exclusive link to DRAFT exam must block non-admins!
      });
      createdDocumentIds.push(draftDoc.document.id);
      createdDiskPaths.push(resolveConfinedPath(draftDoc.document.storageKey));

      // Anonymous access matrix
      const anonPub = await fetch(`${harness!.baseUrl}/api/documents/${publicDoc.id}`);
      assert.equal(anonPub.status, 200, 'Anonymous access to standalone PUBLIC doc allowed');
      assert.equal(anonPub.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(anonPub.headers.get('cross-origin-resource-policy'), 'same-origin');
      assert.ok((anonPub.headers.get('cache-control') || '').includes('public'));

      const anonBadTok = await fetch(`${harness!.baseUrl}/api/documents/${publicDoc.id}`, {
        headers: { Authorization: 'Bearer invalid-token' },
      });
      assert.equal(anonBadTok.status, 401, 'Invalid token on PUBLIC doc must still be rejected with 401');

      const anonAuthDoc = await fetch(`${harness!.baseUrl}/api/documents/${authUpload.document.id}`);
      assert.equal(anonAuthDoc.status, 401, 'Anonymous blocked from AUTHENTICATED doc');

      const anonPrivDoc = await fetch(`${harness!.baseUrl}/api/documents/${privateStudentDoc.id}`);
      assert.equal(anonPrivDoc.status, 401, 'Anonymous blocked from PRIVATE doc');

      const anonDraftDoc = await fetch(`${harness!.baseUrl}/api/documents/${draftDoc.document.id}`);
      assert.equal(anonDraftDoc.status, 401, 'Anonymous blocked from DRAFT exam doc even if PUBLIC');

      const anonMissing = await fetch(`${harness!.baseUrl}/api/documents/99999999`);
      assert.equal(anonMissing.status, 401, 'Anonymous cannot enumerate missing document IDs');

      // Student B (unrelated user) access matrix
      const stBAuth = await fetch(`${harness!.baseUrl}/api/documents/${authUpload.document.id}`, {
        headers: { Authorization: `Bearer ${studentB.token}` },
      });
      assert.equal(stBAuth.status, 200, 'Authenticated student can stream AUTHENTICATED published doc');
      const stBCache = stBAuth.headers.get('cache-control') || '';
      assert.ok(
        stBCache.includes('private') && stBCache.includes('no-store'),
        `AUTHENTICATED doc must prohibit disk caching (got: ${stBCache})`
      );
      assert.equal(stBAuth.headers.get('pragma'), 'no-cache');
      const stBBytes = Buffer.from(await stBAuth.arrayBuffer());
      assert.equal(stBBytes.subarray(0, 5).toString('ascii'), '%PDF-');
      assert.equal(Number(stBAuth.headers.get('content-length')), stBBytes.length);

      // Student B blocked from Student A's PRIVATE doc & Admin's PRIVATE solution
      const stBPriv = await fetch(`${harness!.baseUrl}/api/documents/${privateStudentDoc.id}`, {
        headers: { Authorization: `Bearer ${studentB.token}` },
      });
      assert.equal(stBPriv.status, 403, 'Unrelated user must get 403 on PRIVATE document');

      // Student B also blocked when accessing PRIVATE doc via /api/exams/:slug/pdf?kind=official_solution
      const stBExamPriv = await fetch(
        `${harness!.baseUrl}/api/exams/${publishedExam.slug}/pdf?kind=official_solution`,
        { headers: { Authorization: `Bearer ${studentB.token}` } }
      );
      assert.equal(
        stBExamPriv.status,
        403,
        'Unrelated student must NOT bypass PRIVATE visibility through exam PDF endpoint'
      );

      // Student B blocked from DRAFT exam doc (even though visibility=PUBLIC)
      const stBDraft = await fetch(`${harness!.baseUrl}/api/documents/${draftDoc.document.id}`, {
        headers: { Authorization: `Bearer ${studentB.token}` },
      });
      assert.equal(stBDraft.status, 403, 'Student blocked from DRAFT exam doc');

      // Student A CAN access own PRIVATE doc with strict no-store headers
      const stAOwn = await fetch(`${harness!.baseUrl}/api/documents/${privateStudentDoc.id}`, {
        headers: { Authorization: `Bearer ${studentA.token}` },
      });
      assert.equal(stAOwn.status, 200, 'Owner student can stream own PRIVATE document');
      assert.ok((stAOwn.headers.get('cache-control') || '').includes('no-store'));

      // Admin CAN access PRIVATE solution & DRAFT doc with no-store
      const adminDraft = await fetch(`${harness!.baseUrl}/api/documents/${draftDoc.document.id}`, {
        headers: { Authorization: `Bearer ${admin.token}` },
      });
      assert.equal(adminDraft.status, 200, 'Admin can preview DRAFT exam doc');

      // Denied access attempts logged in audit_logs
      await new Promise((r) => setTimeout(r, 100));
      const deniedAudits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.actorUid, studentB.account.uid),
            eq(auditLogs.action, 'DOCUMENT_ACCESS_DENIED')
          )
        );
      assert.ok(deniedAudits.length >= 2, 'Denied private/unpublished access attempts must be audited');

      return 'PUBLIC/AUTHENTICATED/PRIVATE rules, unrelated-user isolation, no-store headers & audit logs verified';
    });

    // 5. Filename & Content-Disposition header safety + Tutor PDF export headers
    await runTest('5. Filename sanitization, Content-Disposition safety & tutor PDF export headers', async () => {
      const evilName = '..\\..\\evil"\r\nX-Injected: pwned; name=hack\0.pdf';
      const safe = sanitizePdfFilename(evilName);
      assert.equal(/[\r\n\0"'\\/;]/.test(safe), false, 'Sanitized filename must strip control, quote & traversal chars');
      assert.equal(safe.endsWith('.pdf'), true);
      assert.equal(sanitizePdfFilename('.hidden.pdf').startsWith('.'), false, 'Leading dot must be stripped');
      assert.equal(sanitizePdfFilename('CON.pdf'), 'doc-CON.pdf', 'Reserved Windows device names guarded');

      const cd = buildSafeContentDisposition('attachment', evilName);
      assert.equal(/[\r\n\0]/.test(cd), false, 'Content-Disposition must never contain CR/LF/NUL');
      assert.ok(cd.startsWith('attachment; filename="') && cd.includes("filename*=UTF-8''"));

      // Legitimate tutor PDF export route preserved with strict security & no-store headers
      const { conversation: conv } = await createConversation(studentA.account.uid, {
        title: 'Révision Suites "2026"\r\nTest',
        subjectName: 'Mathématiques',
      });
      createdConvIds.push(conv.id);

      const exportResp = await fetch(
        `${harness!.baseUrl}/api/tutor/conversations/${conv.id}/export-pdf`,
        { headers: { Authorization: `Bearer ${studentA.token}` } }
      );
      assert.equal(exportResp.status, 200, 'Tutor PDF export must succeed for owner');
      assert.equal(exportResp.headers.get('content-type'), 'application/pdf');
      assert.equal(exportResp.headers.get('x-content-type-options'), 'nosniff');
      assert.ok((exportResp.headers.get('cache-control') || '').includes('no-store'));
      const exportCd = exportResp.headers.get('content-disposition') || '';
      assert.equal(/[\r\n]/.test(exportCd), false);
      const exportBuf = Buffer.from(await exportResp.arrayBuffer());
      assert.equal(exportBuf.subarray(0, 5).toString('ascii'), '%PDF-');

      // Unrelated student blocked from exporting Student A's tutor conversation PDF
      const otherExport = await fetch(
        `${harness!.baseUrl}/api/tutor/conversations/${conv.id}/export-pdf`,
        { headers: { Authorization: `Bearer ${studentB.token}` } }
      );
      assert.equal(otherExport.status, 404, 'Unrelated user cannot export another student tutor PDF');

      return 'Content-Disposition injection blocked and tutor PDF export security headers preserved';
    });

    // 6. Storage failure handling, deletion reference cleanup, audit logs & RBAC enforcement
    await runTest('6. Storage failure rollback, deletion reference cleanup, orphan reconcile & admin audit logs', async () => {
      const [exam] = await db
        .insert(exams)
        .values({
          slug: `docsec-del-${crypto.randomUUID().slice(0, 8)}`,
          title: 'Deletion & Failure Exam',
          program: 'BEM',
          year: 2026,
          subjectId,
          publicationStatus: 'PUBLISHED',
        })
        .returning();
      createdExamIds.push(exam.id);

      const storageRoot = getDocumentStorageRoot();
      const beforeFiles = new Set(fs.readdirSync(storageRoot));

      // 6a. Simulated disk write error (beforeStageWriteHook) -> zero DB rows, zero files
      await assert.rejects(
        uploadAndLinkExamPdf(
          {
            examId: exam.id,
            target: 'ORIGINAL_EXAM',
            fileBase64: makeValidPdfBase64('Disk Full Fail'),
            originalFilename: 'disk-fail.pdf',
            actorUid: admin.account.uid,
          },
          {
            beforeStageWriteHook: async () => {
              const err = new Error('ENOSPC: no space left on device') as NodeJS.ErrnoException;
              err.code = 'ENOSPC';
              throw err;
            },
          }
        )
      );
      const [examStillUnlinked] = await db.select().from(exams).where(eq(exams.id, exam.id));
      assert.equal(examStillUnlinked.originalDocumentId, null, 'Failed storage write must not claim exam PDF link');

      // 6b. Upload ORIGINAL_EXAM + OFFICIAL_SOLUTION cleanly via HTTP
      const upOrig = await fetch(`${harness!.baseUrl}/api/admin/exams/${exam.id}/upload-pdf`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
          'X-Admin-Confirm': 'ADMIN_UPLOAD_EXAM_PDF',
        },
        body: JSON.stringify({
          filename: 'bem-orig.pdf',
          fileBase64: makeValidPdfBase64('BEM Original Exam'),
          target: 'ORIGINAL_EXAM',
          visibility: 'AUTHENTICATED',
        }),
      });
      assert.equal(upOrig.status, 201);
      const upOrigJson = (await upOrig.json()) as { document: { id: number; storageKey: string } };
      createdDocumentIds.push(upOrigJson.document.id);

      const upSol = await fetch(`${harness!.baseUrl}/api/admin/exams/${exam.id}/upload-pdf`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'Content-Type': 'application/json',
          'X-Admin-Confirm': 'ADMIN_UPLOAD_EXAM_PDF',
        },
        body: JSON.stringify({
          filename: 'bem-sol.pdf',
          fileBase64: makeValidPdfBase64('BEM Official Solution'),
          target: 'OFFICIAL_SOLUTION',
          visibility: 'AUTHENTICATED',
        }),
      });
      assert.equal(upSol.status, 201);
      const upSolJson = (await upSol.json()) as { document: { id: number; storageKey: string } };
      createdDocumentIds.push(upSolJson.document.id);

      // 6c. Student RBAC check on upload, delete & reconcile + missing X-Admin-Confirm check
      const studentDel = await fetch(
        `${harness!.baseUrl}/api/admin/documents/${upOrigJson.document.id}`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${studentA.token}`,
            'X-Admin-Confirm': 'ADMIN_DELETE_DOCUMENT',
          },
        }
      );
      assert.equal(studentDel.status, 403, 'Student cannot delete admin documents');

      const unconfirmedDel = await fetch(
        `${harness!.baseUrl}/api/admin/documents/${upOrigJson.document.id}`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${admin.token}` },
        }
      );
      assert.equal(unconfirmedDel.status, 403, 'Admin delete without explicit confirmation header must be rejected');

      // 6d. Delete both documents via HTTP -> clears exam & exam_solutions references cleanly, deletes files, logs audits
      for (const docInfo of [upOrigJson.document, upSolJson.document]) {
        const delResp = await fetch(`${harness!.baseUrl}/api/admin/documents/${docInfo.id}`, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${admin.token}`,
            'X-Admin-Confirm': 'ADMIN_DELETE_DOCUMENT',
          },
        });
        assert.equal(delResp.status, 200);
        assert.equal(
          fs.existsSync(resolveConfinedPath(docInfo.storageKey)),
          false,
          'Deleted document disk file must be unlinked'
        );
      }

      const [examAfterDel] = await db.select().from(exams).where(eq(exams.id, exam.id));
      assert.equal(examAfterDel.originalDocumentId, null, 'Deleting document must clear exams.originalDocumentId');
      const [solAfterDel] = await db
        .select()
        .from(examSolutions)
        .where(eq(examSolutions.examId, exam.id));
      assert.equal(solAfterDel.solutionDocumentId, null, 'Deleting document must clear exam_solutions.solutionDocumentId');

      // Exam PDF delivery falls back smoothly to generated ONEC PDF after document deletion
      const fallbackPdf = await fetch(`${harness!.baseUrl}/api/exams/${exam.slug}/pdf`, {
        headers: { Authorization: `Bearer ${studentA.token}` },
      });
      assert.equal(fallbackPdf.status, 200);
      assert.equal(fallbackPdf.headers.get('x-fahamni-pdf-source'), 'generated');

      // 6e. linkPdfToExam refuses missing backing disk file
      const [ghostDoc] = await db
        .insert(documents)
        .values({
          storageKey: `${crypto.randomUUID()}.pdf`,
          originalFilename: 'missing-ghost.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 120,
          sha256Checksum: 'a'.repeat(64),
          uploadedByUid: admin.account.uid,
          visibility: 'AUTHENTICATED',
        })
        .returning();
      createdDocumentIds.push(ghostDoc.id);
      await assert.rejects(
        linkPdfToExam({
          examId: exam.id,
          documentId: ghostDoc.id,
          target: 'ORIGINAL_EXAM',
          actorUid: admin.account.uid,
        }),
        (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_FILE_MISSING'
      );

      // 6f. Admin reconcile endpoint cleans stray/orphan files & logs ADMIN_RECONCILE_DOCUMENTS
      const strayTmp = `${crypto.randomUUID()}.pdf.tmp`;
      const strayTxt = `stray-${crypto.randomUUID()}.txt`;
      fs.writeFileSync(path.join(storageRoot, strayTmp), 'tmp');
      fs.writeFileSync(path.join(storageRoot, strayTxt), 'stray');
      createdDiskPaths.push(path.join(storageRoot, strayTmp), path.join(storageRoot, strayTxt));

      const recResp = await fetch(`${harness!.baseUrl}/api/admin/documents/reconcile`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${admin.token}`,
          'X-Admin-Confirm': 'ADMIN_RECONCILE_DOCUMENTS',
        },
      });
      assert.equal(recResp.status, 200);
      const recJson = (await recResp.json()) as {
        removedTempFiles: string[];
        removedOrphanPdfFiles: string[];
        missingDiskFiles: string[];
      };
      assert.ok(recJson.removedTempFiles.includes(strayTmp));
      assert.ok(recJson.removedOrphanPdfFiles.includes(strayTxt));
      assert.ok(recJson.missingDiskFiles.includes(ghostDoc.storageKey));

      // Verify all admin upload, delete & reconcile actions are audited
      const adminAudits = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.actorUid, admin.account.uid))
        .orderBy(desc(auditLogs.createdAt));
      const actions = new Set(adminAudits.map((a) => a.action));
      assert.ok(actions.has('ADMIN_UPLOAD_EXAM_PDF'), 'ADMIN_UPLOAD_EXAM_PDF must be logged');
      assert.ok(actions.has('ADMIN_DELETE_DOCUMENT'), 'ADMIN_DELETE_DOCUMENT must be logged');
      assert.ok(actions.has('ADMIN_RECONCILE_DOCUMENTS'), 'ADMIN_RECONCILE_DOCUMENTS must be logged');

      const afterAllFiles = new Set(fs.readdirSync(storageRoot));
      const strayAfter = [...afterAllFiles].filter(
        (f) => !beforeFiles.has(f) && (f === strayTmp || f === strayTxt || f === upOrigJson.document.storageKey)
      );
      assert.equal(strayAfter.length, 0);

      return 'Storage rollback, deletion FK cleanup, missing-file link guard, orphan reconcile & admin audits verified';
    });

    // 7. Live running test server protects admin & private document routes
    await runTest('7. Live test server protects admin & private document routes', async () => {
      const resDoc = await fetch(`${harness!.baseUrl}/api/documents/99999999`);
      const resAdminDocs = await fetch(`${harness!.baseUrl}/api/admin/documents`);
      const resExamPdf = await fetch(`${harness!.baseUrl}/api/exams/1/pdf`);
      assert.equal(resDoc.status, 401);
      assert.equal(resAdminDocs.status, 401);
      assert.equal(resExamPdf.status, 401);
      return 'Live test server returns 401 on anonymous document, exam PDF & admin document routes';
    });

    // 8. Concurrent upload vs orphan reconciliation, streaming SHA-256 tamper detection & concurrent upload/delete
    await runTest('8. Concurrent upload vs orphan reconcile (gracePeriodMs=0), streaming SHA-256 tamper detection & concurrent delete', async () => {
      const storageRoot = getDocumentStorageRoot();

      // 8a. Startup storage writability probe succeeds
      const probe = await verifyDocumentStorageWritable();
      assert.equal(probe.rootPath, storageRoot);

      // 8b. Concurrent upload must NOT have its staging or promoted file deleted by reconcileOrphanedDocumentFiles({ gracePeriodMs: 0 })
      const pdfBuf = makeValidPdfBuffer('Concurrent Reconcile Protection PDF');
      const base64 = pdfBuf.toString('base64');
      let reconcileCalledMidUpload = false;
      let midUploadRemovedOrphans: string[] = [];
      let midUploadRemovedTemps: string[] = [];

      const docProtected = await saveValidatedPdfDocument(
        {
          fileBase64: base64,
          originalFilename: 'concurrent-upload-reconcile.pdf',
          uploadedByUid: admin.account.uid,
          visibility: 'AUTHENTICATED',
        },
        {
          beforeCommitHook: async () => {
            reconcileCalledMidUpload = true;
            // At this instant the final .pdf is promoted on disk, while the DB row is uncommitted!
            const rec = await reconcileOrphanedDocumentFiles({ gracePeriodMs: 0 });
            midUploadRemovedOrphans = rec.removedOrphanPdfFiles;
            midUploadRemovedTemps = rec.removedTempFiles;
          },
        }
      );
      createdDocumentIds.push(docProtected.id);
      createdDiskPaths.push(path.join(storageRoot, docProtected.storageKey));

      assert.equal(reconcileCalledMidUpload, true, 'beforeCommitHook must execute during upload');
      assert.ok(
        !midUploadRemovedOrphans.includes(docProtected.storageKey),
        'Reconciliation must NEVER delete an in-flight upload file before DB commit'
      );
      assert.ok(
        !midUploadRemovedTemps.includes(`${docProtected.storageKey}.tmp`),
        'Reconciliation must NEVER delete an in-flight staging temp file'
      );
      assert.equal(
        fs.existsSync(path.join(storageRoot, docProtected.storageKey)),
        true,
        'Committed upload file must survive concurrent reconciliation'
      );

      // Verify clean streaming read succeeds on untampered file
      const validStreamResult = await getDocumentStreamForUser(docProtected.id, studentA.account);
      assert.ok(validStreamResult, 'Expected valid stream descriptor');
      assert.equal(validStreamResult.doc.id, docProtected.id);
      validStreamResult.createReadStream().destroy();

      // 8c. Streaming SHA-256 verification detects disk tampering even when sizeBytes & %PDF- header are preserved
      const diskPath = path.join(storageRoot, docProtected.storageKey);
      const originalBytes = fs.readFileSync(diskPath);
      const tamperedBytes = Buffer.from(originalBytes);
      // Mutate 1 byte inside the PDF text payload while preserving exact file size & %PDF- header
      const markerIdx = tamperedBytes.indexOf('Concurrent Reconcile');
      assert.ok(markerIdx > 16, 'Expected payload marker inside minimal PDF');
      tamperedBytes[markerIdx] = tamperedBytes[markerIdx] === 0x43 ? 0x58 : 0x43;
      assert.equal(tamperedBytes.length, originalBytes.length);
      fs.writeFileSync(diskPath, tamperedBytes);

      await assert.rejects(
        getDocumentStreamForUser(docProtected.id, studentA.account),
        (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_CHECKSUM_MISMATCH',
        'getDocumentStreamForUser must reject tampered disk file with DOCUMENT_CHECKSUM_MISMATCH'
      );

      // Restore valid bytes so cleanup/delete verifies normally
      fs.writeFileSync(diskPath, originalBytes);

      // 8d. Concurrent uploads & deletions stay isolated and never corrupt surviving files
      const concurrentUploads = await Promise.all([
        saveValidatedPdfDocument({
          fileBase64: makeValidPdfBuffer('Concurrent Doc A').toString('base64'),
          originalFilename: 'concurrent-a.pdf',
          uploadedByUid: admin.account.uid,
          visibility: 'AUTHENTICATED',
        }),
        saveValidatedPdfDocument({
          fileBase64: makeValidPdfBuffer('Concurrent Doc B').toString('base64'),
          originalFilename: 'concurrent-b.pdf',
          uploadedByUid: admin.account.uid,
          visibility: 'AUTHENTICATED',
        }),
      ]);
      for (const d of concurrentUploads) {
        createdDocumentIds.push(d.id);
        createdDiskPaths.push(path.join(storageRoot, d.storageKey));
      }

      // Delete docProtected and concurrentUploads[0] concurrently while uploading a 3rd doc
      const [, , docC] = await Promise.all([
        deleteDocumentForAdmin(docProtected.id, admin.account.uid),
        deleteDocumentForAdmin(concurrentUploads[0].id, admin.account.uid),
        saveValidatedPdfDocument({
          fileBase64: makeValidPdfBuffer('Concurrent Doc C').toString('base64'),
          originalFilename: 'concurrent-c.pdf',
          uploadedByUid: admin.account.uid,
          visibility: 'AUTHENTICATED',
        }),
      ]);
      createdDocumentIds.push(docC.id);
      createdDiskPaths.push(path.join(storageRoot, docC.storageKey));

      assert.equal(fs.existsSync(path.join(storageRoot, docProtected.storageKey)), false);
      assert.equal(fs.existsSync(path.join(storageRoot, concurrentUploads[0].storageKey)), false);
      assert.equal(fs.existsSync(path.join(storageRoot, concurrentUploads[1].storageKey)), true);
      assert.equal(fs.existsSync(path.join(storageRoot, docC.storageKey)), true);

      const streamB = await getDocumentStreamForUser(concurrentUploads[1].id, studentA.account);
      assert.ok(streamB);
      streamB.createReadStream().destroy();
      const streamC = await getDocumentStreamForUser(docC.id, studentA.account);
      assert.ok(streamC);
      streamC.createReadStream().destroy();

      return 'Concurrent upload survived gracePeriodMs=0 reconcile, streaming SHA-256 caught same-size disk tamper, concurrent upload/delete verified';
    });

    // 9. Production storage topology & multi-replica restriction fail-closed validation
    await runTest('9. Startup config enforces explicit storage topology & blocks unsafe multi-replica local disk in production', async () => {
      const baseProdEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        PORT: '3000',
        APP_URL: 'https://fahamni.example.dz',
        SQL_HOST: '10.0.0.5',
        SQL_USER: 'fahamni_app',
        SQL_PASSWORD: 'strong_production_password_1234',
        SQL_DB_NAME: 'fahamni_prod',
        SQL_SSL: 'require',
        GEMINI_API_KEY: 'AIzaSyProdDummyKeyForValidationOnly123456',
      };

      // 9a. Single-replica local storage in production succeeds explicitly
      const singleOk = validateStartupEnvironment(
        {
          ...baseProdEnv,
          DOCUMENT_STORAGE_MODE: 'single_replica_local',
          DEPLOYMENT_REPLICAS: '1',
        },
        { requireDistIndex: false }
      );
      assert.equal(singleOk.documentStorageMode, 'single_replica_local');
      assert.equal(singleOk.deploymentReplicas, 1);

      // 9b. Multi-replica in production with single_replica_local MUST FAIL CLOSED
      assert.throws(
        () =>
          validateStartupEnvironment(
            {
              ...baseProdEnv,
              DOCUMENT_STORAGE_MODE: 'single_replica_local',
              DEPLOYMENT_REPLICAS: '3',
            },
            { requireDistIndex: false }
          ),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes('DEPLOYMENT_REPLICAS > 1') &&
          err.message.includes('DOCUMENT_STORAGE_MODE=single_replica_local')
      );

      // 9c. shared_posix without explicit DOCUMENT_STORAGE_ROOT MUST FAIL CLOSED
      assert.throws(
        () =>
          validateStartupEnvironment(
            {
              ...baseProdEnv,
              DOCUMENT_STORAGE_MODE: 'shared_posix',
              DEPLOYMENT_REPLICAS: '2',
            },
            { requireDistIndex: false }
          ),
        (err: unknown) =>
          err instanceof Error && err.message.includes('DOCUMENT_STORAGE_ROOT must be explicitly configured')
      );

      // 9d. shared_posix with explicit DOCUMENT_STORAGE_ROOT and multiple replicas succeeds
      const multiOk = validateStartupEnvironment(
        {
          ...baseProdEnv,
          DOCUMENT_STORAGE_MODE: 'shared_posix',
          DOCUMENT_STORAGE_ROOT: '/mnt/fahamni-shared/documents',
          DEPLOYMENT_REPLICAS: '3',
        },
        { requireDistIndex: false }
      );
      assert.equal(multiOk.documentStorageMode, 'shared_posix');
      assert.equal(multiOk.deploymentReplicas, 3);

      // 9e. Invalid DOCUMENT_STORAGE_MODE fails closed
      assert.throws(
        () =>
          validateStartupEnvironment(
            {
              ...baseProdEnv,
              DOCUMENT_STORAGE_MODE: 'ephemeral_yolo',
            },
            { requireDistIndex: false }
          ),
        (err: unknown) =>
          err instanceof Error && err.message.includes('DOCUMENT_STORAGE_MODE must be either')
      );

      return 'Single-replica restriction, multi-replica local-disk block, shared_posix root check & invalid mode rejection verified';
    });

    // 10. Cloud Exam Archive Sync (GitHub / Google Drive / S3 / GCS) — SSRF, Manifest & Pipeline Integrity
    await runTest('10. Cloud Exam Archive Sync enforces SSRF allowlist/DNS/redirect blocks, dry-run, SHA-256 dedup & PDF exploit rejection', async () => {
      const storageRoot = getDocumentStorageRoot();

      // 10a. URL normalization & host allowlist checks
      const ghRaw = normalizeAndValidateCloudUrl(
        'https://github.com/fahamni-org/bac-archive/blob/main/2025/math-sujet.pdf'
      );
      assert.equal(
        ghRaw.toString(),
        'https://raw.githubusercontent.com/fahamni-org/bac-archive/main/2025/math-sujet.pdf',
        'GitHub /blob/ URL must normalize to raw.githubusercontent.com'
      );

      const gdriveDirect = normalizeAndValidateCloudUrl(
        'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUv/view?usp=sharing'
      );
      assert.equal(
        gdriveDirect.toString(),
        'https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMnOpQrStUv',
        'Google Drive /file/d/<id>/view URL must normalize to uc?export=download'
      );

      // Custom host via EXAM_ARCHIVE_SYNC_ALLOWED_HOSTS
      const customAllowed = normalizeAndValidateCloudUrl(
        'https://cdn.my-school-archive.dz/bac/manifest.json',
        { EXAM_ARCHIVE_SYNC_ALLOWED_HOSTS: 'cdn.my-school-archive.dz' }
      );
      assert.equal(customAllowed.hostname, 'cdn.my-school-archive.dz');

      // Disallowed protocol, credentials, explicit ports, raw IPs & arbitrary hosts must fail closed
      assert.throws(
        () => normalizeAndValidateCloudUrl('http://raw.githubusercontent.com/a/b/main/x.pdf'),
        (err: unknown) => err instanceof ArchiveSyncError && err.code === 'INSECURE_ARCHIVE_URL'
      );
      assert.throws(
        () => normalizeAndValidateCloudUrl('https://user:pass@raw.githubusercontent.com/a/b/main/x.pdf'),
        (err: unknown) => err instanceof ArchiveSyncError && err.code === 'INVALID_ARCHIVE_URL'
      );
      assert.throws(
        () => normalizeAndValidateCloudUrl('https://raw.githubusercontent.com:8443/a/b/main/x.pdf'),
        (err: unknown) => err instanceof ArchiveSyncError && err.code === 'INVALID_ARCHIVE_URL'
      );
      assert.throws(
        () => normalizeAndValidateCloudUrl('https://169.254.169.254/latest/meta-data'),
        (err: unknown) => err instanceof ArchiveSyncError && err.code === 'DISALLOWED_ARCHIVE_HOST'
      );
      assert.throws(
        () => normalizeAndValidateCloudUrl('https://127.0.0.1/admin'),
        (err: unknown) => err instanceof ArchiveSyncError && err.code === 'DISALLOWED_ARCHIVE_HOST'
      );
      assert.throws(
        () => normalizeAndValidateCloudUrl('https://evil.example.com/manifest.json'),
        (err: unknown) => err instanceof ArchiveSyncError && err.code === 'DISALLOWED_ARCHIVE_HOST'
      );

      // Private / reserved IP checks
      assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
      assert.equal(isPrivateOrReservedIp('10.2.3.4'), true);
      assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
      assert.equal(isPrivateOrReservedIp('172.16.0.9'), true);
      assert.equal(isPrivateOrReservedIp('192.168.1.5'), true);
      assert.equal(isPrivateOrReservedIp('::1'), true);
      assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
      assert.equal(isPrivateOrReservedIp('fe80::1'), true);
      assert.equal(isPrivateOrReservedIp('140.82.112.4'), false);

      // 10b. DNS private-IP SSRF blocking (fetchImpl must NEVER be invoked)
      let fetchInvokedOnPrivateIp = false;
      for (const privateAddr of ['169.254.169.254', '10.0.0.1', '127.0.0.1', '::ffff:127.0.0.1']) {
        await assert.rejects(
          safeFetchCloudBuffer(
            'https://raw.githubusercontent.com/fahamni/archive/main/manifest.json',
            { maxBytes: 1024 * 1024, timeoutMs: 5000, accept: 'application/json' },
            {
              resolveDns: async () => [{ address: privateAddr }],
              fetchImpl: async () => {
                fetchInvokedOnPrivateIp = true;
                return new Response('should never run', { status: 200 });
              },
            }
          ),
          (err: unknown) => err instanceof ArchiveSyncError && err.code === 'SSRF_PRIVATE_IP_BLOCKED'
        );
      }
      assert.equal(fetchInvokedOnPrivateIp, false, 'fetchImpl must never be called when DNS resolves to private IP');

      // 10c. Redirect SSRF blocking (302 from allowlisted host -> metadata IP or disallowed host)
      await assert.rejects(
        safeFetchCloudBuffer(
          'https://raw.githubusercontent.com/fahamni/archive/main/redir.pdf',
          { maxBytes: 1024 * 1024, timeoutMs: 5000, accept: 'application/pdf' },
          {
            resolveDns: async () => [{ address: '140.82.112.4' }],
            fetchImpl: async () =>
              new Response(null, {
                status: 302,
                headers: { location: 'http://169.254.169.254/latest/meta-data/iam' },
              }),
          }
        ),
        (err: unknown) => err instanceof ArchiveSyncError && err.code === 'INSECURE_ARCHIVE_URL'
      );

      await assert.rejects(
        safeFetchCloudBuffer(
          'https://raw.githubusercontent.com/fahamni/archive/main/redir2.pdf',
          { maxBytes: 1024 * 1024, timeoutMs: 5000, accept: 'application/pdf' },
          {
            resolveDns: async () => [{ address: '140.82.112.4' }],
            fetchImpl: async () =>
              new Response(null, {
                status: 302,
                headers: { location: 'https://untrusted.attacker.invalid/secret.pdf' },
              }),
          }
        ),
        (err: unknown) => err instanceof ArchiveSyncError && err.code === 'DISALLOWED_ARCHIVE_HOST'
      );

      // 10d. CSV & JSON manifest parsing
      const uniqueSuffix = crypto.randomBytes(4).toString('hex');
      const okSlug = `sync-bac-math-${uniqueSuffix}`;
      const badSlug = `sync-bac-malicious-${uniqueSuffix}`;

      const csvSample = [
        'slug,title,program,year,subject,branch,coeff,durationMinutes,examPdfUrl,solutionPdfUrl',
        `${okSlug},"BAC 2025 Sync Test Math",BAC,2025,Mathématiques,Sciences Expérimentales,5,210,https://raw.githubusercontent.com/fahamni/archive/main/${okSlug}-sujet.pdf,https://raw.githubusercontent.com/fahamni/archive/main/${okSlug}-corrige.pdf`,
      ].join('\n');
      const parsedCsv = parseArchiveManifest(csvSample, 'csv');
      assert.equal(parsedCsv.length, 1);
      assert.equal(parsedCsv[0].slug, okSlug);
      assert.equal(parsedCsv[0].year, 2025);

      const validSujetPdf = makeValidPdfBuffer(`Cloud Archive Sync Sujet ${uniqueSuffix}`);
      const validCorrigePdf = makeValidPdfBuffer(`Cloud Archive Sync Corrige ${uniqueSuffix}`);
      const maliciousPdf = Buffer.from(
        '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>\nendobj\n%%EOF\n',
        'utf8'
      );

      const jsonManifest = JSON.stringify({
        exams: [
          {
            slug: okSlug,
            title: `BAC 2025 Sync Math ${uniqueSuffix}`,
            program: 'BAC',
            year: 2025,
            subject: 'Mathématiques',
            branch: 'Sciences Expérimentales',
            coeff: 5,
            durationMinutes: 210,
            examPdfUrl: `https://github.com/fahamni/archive/blob/main/${okSlug}-sujet.pdf`,
            solutionPdfUrl: `https://raw.githubusercontent.com/fahamni/archive/main/${okSlug}-corrige.pdf`,
          },
          {
            slug: badSlug,
            title: `BAC 2025 Spoofed PDF ${uniqueSuffix}`,
            program: 'BAC',
            year: 2025,
            subject: 'Mathématiques',
            examPdfUrl: `https://raw.githubusercontent.com/fahamni/archive/main/${badSlug}-evil.pdf`,
          },
        ],
      });

      const mockDeps = {
        resolveDns: async () => [{ address: '140.82.112.4' }],
        fetchImpl: async (urlInput: string | URL | Request) => {
          const urlStr = typeof urlInput === 'string' ? urlInput : urlInput.toString();
          if (urlStr.endsWith(`${okSlug}-sujet.pdf`)) {
            return new Response(new Uint8Array(validSujetPdf), {
              status: 200,
              headers: { 'content-type': 'application/pdf' },
            });
          }
          if (urlStr.endsWith(`${okSlug}-corrige.pdf`)) {
            return new Response(new Uint8Array(validCorrigePdf), {
              status: 200,
              headers: { 'content-type': 'application/pdf' },
            });
          }
          if (urlStr.endsWith(`${badSlug}-evil.pdf`)) {
            return new Response(new Uint8Array(maliciousPdf), {
              status: 200,
              headers: { 'content-type': 'application/pdf' },
            });
          }
          return new Response('Not found', { status: 404 });
        },
      };

      // 10e. Dry-run creates zero DB rows
      const dryRunResult = await syncExamArchiveFromManifest(
        {
          manifestText: jsonManifest,
          format: 'json',
          dryRun: true,
          actorUid: admin.account.uid,
        },
        mockDeps
      );
      assert.equal(dryRunResult.dryRun, true);
      assert.equal(dryRunResult.totalEntries, 2);
      assert.equal(dryRunResult.createdExams, 0);
      assert.equal(dryRunResult.importedPdfs, 0);
      const [dryCheck] = await db.select().from(exams).where(eq(exams.slug, okSlug));
      assert.equal(dryCheck, undefined, 'Dry-run must not persist any exam rows');

      // 10f. Real sync imports valid exam + 2 PDFs and rejects malicious PDF with 0 orphan exam rows
      const firstRun = await syncExamArchiveFromManifest(
        {
          manifestText: jsonManifest,
          format: 'json',
          dryRun: false,
          actorUid: admin.account.uid,
        },
        mockDeps
      );

      // Register cleanup immediately for any created DB rows/documents
      const [syncedExam] = await db.select().from(exams).where(eq(exams.slug, okSlug));
      assert.ok(syncedExam, 'Valid manifest exam must be created in PostgreSQL');
      createdExamIds.push(syncedExam.id);
      if (syncedExam.originalDocumentId) {
        createdDocumentIds.push(syncedExam.originalDocumentId);
        const [origDoc] = await db.select().from(documents).where(eq(documents.id, syncedExam.originalDocumentId));
        if (origDoc) createdDiskPaths.push(path.join(storageRoot, origDoc.storageKey));
      }
      const [syncedSol] = await db
        .select()
        .from(examSolutions)
        .where(and(eq(examSolutions.examId, syncedExam.id), eq(examSolutions.isOfficial, true)));
      assert.ok(syncedSol?.solutionDocumentId, 'Official solution PDF must be linked');
      createdDocumentIds.push(syncedSol.solutionDocumentId);
      const [solDoc] = await db.select().from(documents).where(eq(documents.id, syncedSol.solutionDocumentId));
      if (solDoc) createdDiskPaths.push(path.join(storageRoot, solDoc.storageKey));

      assert.equal(firstRun.createdExams, 1);
      assert.equal(firstRun.importedPdfs, 2);
      assert.equal(firstRun.failedItems, 1);

      const [badExamCheck] = await db.select().from(exams).where(eq(exams.slug, badSlug));
      assert.equal(badExamCheck, undefined, 'Rejected malicious PDF entry must leave zero orphan exam rows');

      // 10g. Second sync run with identical PDFs skips cleanly by SHA-256 checksum
      const secondRun = await syncExamArchiveFromManifest(
        {
          manifestText: JSON.stringify({
            exams: [
              {
                slug: okSlug,
                title: `BAC 2025 Sync Math ${uniqueSuffix}`,
                program: 'BAC',
                year: 2025,
                subject: 'Mathématiques',
                branch: 'Sciences Expérimentales',
                coeff: 5,
                durationMinutes: 210,
                examPdfUrl: `https://github.com/fahamni/archive/blob/main/${okSlug}-sujet.pdf`,
                solutionPdfUrl: `https://raw.githubusercontent.com/fahamni/archive/main/${okSlug}-corrige.pdf`,
              },
            ],
          }),
          format: 'json',
          dryRun: false,
          actorUid: admin.account.uid,
        },
        mockDeps
      );
      assert.equal(secondRun.createdExams, 0);
      assert.equal(secondRun.importedPdfs, 0);
      assert.equal(secondRun.skippedPdfs, 2);
      assert.equal(secondRun.failedItems, 0);

      // Verify ADMIN_EXAM_ARCHIVE_SYNCED audit log recorded
      const syncAudits = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.actorUid, admin.account.uid), eq(auditLogs.action, 'ADMIN_EXAM_ARCHIVE_SYNCED')));
      assert.ok(syncAudits.length >= 2, 'ADMIN_EXAM_ARCHIVE_SYNCED audit log must be recorded for dry-run and real runs');

      return 'Cloud URL normalization, DNS/redirect SSRF blocking, CSV/JSON dry-run, pipeline import, SHA-256 dedup & exploit-PDF rejection verified';
    });

    // 11. Crash-scenario & failure-injection tests (Prompt 3)
    await runTest('11. Crash recovery: post-rename DB rollback, SIGKILL orphan cleanup, DB fail-closed reconcile & unmounted storage safety', async () => {
      const storageRoot = getDocumentStorageRoot();
      const beforeFiles = new Set(fs.readdirSync(storageRoot));

      // 11a. Failure AFTER atomic rename() BEFORE DB commit rolls back both DB row and promoted .pdf
      const failIdempotencyKey = `post-rename-fail-${crypto.randomUUID().slice(0, 8)}`;
      await assert.rejects(
        saveValidatedPdfDocument(
          {
            fileBase64: makeValidPdfBase64('Post-rename crash rollback test'),
            originalFilename: 'post-rename-fail.pdf',
            uploadedByUid: admin.account.uid,
            visibility: 'AUTHENTICATED',
            idempotencyKey: failIdempotencyKey,
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_DB_COMMIT_FAILURE_AFTER_RENAME');
            },
          }
        ),
        (err: unknown) => err instanceof DocumentStorageError && err.code === 'STORAGE_PERSIST_FAILED'
      );

      const [rolledBackRow] = await db
        .select()
        .from(documents)
        .where(eq(documents.idempotencyKey, failIdempotencyKey));
      assert.equal(rolledBackRow, undefined, 'DB row must roll back cleanly on post-rename commit failure');

      const afterRollbackFiles = new Set(fs.readdirSync(storageRoot));
      const leakedAfterRollback = [...afterRollbackFiles].filter((f) => !beforeFiles.has(f));
      assert.equal(
        leakedAfterRollback.length,
        0,
        `Promoted file must be immediately unlinked when DB commit fails (found: ${leakedAfterRollback.join(', ')})`
      );

      // 11b. Simulated hard crash (SIGKILL) leaving orphan .pdf & partial .pdf.tmp on disk
      const validCommitted = await saveValidatedPdfDocument({
        fileBase64: makeValidPdfBase64('Committed Survivor PDF'),
        originalFilename: 'survivor-doc.pdf',
        uploadedByUid: admin.account.uid,
        visibility: 'AUTHENTICATED',
      });
      createdDocumentIds.push(validCommitted.id);
      createdDiskPaths.push(path.join(storageRoot, validCommitted.storageKey));

      const crashedOrphanPdf = `${crypto.randomUUID()}.pdf`;
      const crashedPartialTmp = `${crypto.randomUUID()}.pdf.tmp`;
      const orphanPdfPath = path.join(storageRoot, crashedOrphanPdf);
      const partialTmpPath = path.join(storageRoot, crashedPartialTmp);
      fs.writeFileSync(orphanPdfPath, makeValidPdfBuffer('SIGKILL Orphan PDF'));
      fs.writeFileSync(partialTmpPath, '%PDF-1.4 partial crash');
      createdDiskPaths.push(orphanPdfPath, partialTmpPath);

      // Backdate mtime past grace window (10 min ago) to simulate stale crash artifacts
      const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000);
      fs.utimesSync(orphanPdfPath, tenMinAgo, tenMinAgo);
      fs.utimesSync(partialTmpPath, tenMinAgo, tenMinAgo);

      // 11c. Database failure during reconciliation MUST fail closed and delete ZERO files
      await assert.rejects(
        reconcileOrphanedDocumentFiles({
          gracePeriodMs: 60_000,
          queryKnownKeys: async () => {
            throw new Error('SIMULATED_PG_OUTAGE_INITIAL_SNAPSHOT');
          },
        }),
        /SIMULATED_PG_OUTAGE_INITIAL_SNAPSHOT/
      );
      assert.equal(fs.existsSync(orphanPdfPath), true, 'Initial DB failure must not delete any disk files');
      assert.equal(fs.existsSync(partialTmpPath), true, 'Initial DB failure must not delete temp files');
      assert.equal(
        fs.existsSync(path.join(storageRoot, validCommitted.storageKey)),
        true,
        'Committed file must remain intact on DB failure'
      );

      // Per-file DB re-verification failure must also fail closed BEFORE unlinking the candidate orphan
      await assert.rejects(
        reconcileOrphanedDocumentFiles({
          gracePeriodMs: 60_000,
          verifyKeyInDb: async () => {
            throw new Error('SIMULATED_PG_OUTAGE_PER_FILE_VERIFY');
          },
        }),
        /SIMULATED_PG_OUTAGE_PER_FILE_VERIFY/
      );
      assert.equal(
        fs.existsSync(orphanPdfPath),
        true,
        'Per-file DB verification failure must fail closed and NOT unlink candidate PDF'
      );
      assert.equal(
        fs.existsSync(path.join(storageRoot, validCommitted.storageKey)),
        true,
        'Committed file must remain untouched on mid-reconcile DB failure'
      );

      // Now run healthy reconciliation -> cleans SIGKILL orphans while preserving committed document
      const healthyRec = await reconcileOrphanedDocumentFiles({ gracePeriodMs: 60_000 });
      assert.ok(healthyRec.removedOrphanPdfFiles.includes(crashedOrphanPdf), 'Orphan PDF cleaned after grace window');
      assert.equal(fs.existsSync(orphanPdfPath), false);
      assert.equal(fs.existsSync(partialTmpPath), false);
      assert.equal(
        fs.existsSync(path.join(storageRoot, validCommitted.storageKey)),
        true,
        'Valid committed PDF must survive reconciliation'
      );

      // 11d. Missing / unmounted storage directory produces safe observable 503 error without leaking OS paths
      const unmountedSentinelPath = path.join(
        os.tmpdir(),
        `fahamni-secret-unmounted-mountpoint-${crypto.randomUUID()}`
      );
      await assert.rejects(
        verifyDocumentStorageWritable({
          storageRootOverride: unmountedSentinelPath,
          requirePreexistingDir: true,
        }),
        (err: unknown) => {
          assert.ok(err instanceof DocumentStorageError);
          assert.equal(err.statusCode, 503);
          assert.equal(err.code, 'DOCUMENT_STORAGE_UNAVAILABLE');
          assert.equal(
            err.message.includes(unmountedSentinelPath),
            false,
            'Error message must NOT leak raw OS mount path'
          );
          return true;
        }
      );

      await assert.rejects(
        reconcileOrphanedDocumentFiles({
          storageRootOverride: unmountedSentinelPath,
          gracePeriodMs: 0,
        }),
        (err: unknown) => {
          assert.ok(err instanceof DocumentStorageError);
          assert.equal(err.statusCode, 503);
          assert.equal(err.code, 'DOCUMENT_STORAGE_UNAVAILABLE');
          assert.equal(
            err.message.includes(unmountedSentinelPath),
            false,
            'Reconciliation error must NOT leak raw OS path or silently create unmounted dir'
          );
          return true;
        }
      );
      assert.equal(
        fs.existsSync(unmountedSentinelPath),
        false,
        'Reconciliation must NOT silently mkdir a missing/unmounted storage root'
      );

      // 11e. Persistence across replica/container restart: committed doc remains readable & SHA-256 verified
      const streamAfterRestart = await getDocumentStreamForUser(validCommitted.id, studentA.account);
      assert.ok(streamAfterRestart, 'Committed document must remain readable from persistent storage');
      assert.equal(streamAfterRestart.doc.sha256Checksum, validCommitted.sha256Checksum);
      streamAfterRestart.createReadStream().destroy();

      return 'Post-rename DB rollback, SIGKILL orphan cleanup, fail-closed DB reconcile, unmounted-root 503 safety (zero path leaks), and restart persistence verified';
    });

    console.log(`\nALL ${results.length}/${results.length} DOCUMENT STORAGE SECURITY TESTS PASSED.`);
  } finally {
    if (harness) {
      await harness.close();
    }
    await cleanup();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nTEST SUITE FAILED:', err);
    process.exit(1);
  });
