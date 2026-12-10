import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import {
  ensureQaEnvironmentDefaults,
  initializeQaEnvironmentAndPreflight,
  setupIsolatedQaDatabase,
} from '../scripts/qa-db-setup.ts';

ensureQaEnvironmentDefaults();

import { db } from '../src/db/index.ts';
import {
  auditLogs,
  documents,
  exams,
  examSolutions,
  profiles,
  studentProfiles,
  subjects,
} from '../src/db/schema.ts';
import {
  deleteDocumentForAdmin,
  DocumentStorageError,
  generateOfficialExamPdfBuffer,
  reconcileOrphanedDocumentFiles,
  saveValidatedPdfDocument,
  uploadAndLinkExamPdf,
  verifyDocumentStorageWritable,
} from '../src/db/documents.ts';
import { validateStartupEnvironment, StartupConfigError } from '../src/lib/envConfig.ts';

const trackedUids = new Set<string>();
const trackedExamIds = new Set<number>();
const trackedDocIds = new Set<number>();
const trackedTempDirs = new Set<string>();

function makeTempStorageRoot(): string {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'fahamni-storage-matrix-'));
  trackedTempDirs.add(rootPath);
  return rootPath;
}

async function createEphemeralAdmin() {
  const uid = `store-matrix-${crypto.randomUUID()}`;
  const email = `${uid}@fahamni.test`;
  trackedUids.add(uid);

  await db.insert(profiles).values({
    uid,
    email,
    fullName: 'Storage Matrix Admin',
    role: 'ADMIN',
    isActive: true,
  });

  return uid;
}

async function createTestExam(adminUid: string) {
  const [subRow] = await db
    .insert(subjects)
    .values({
      name: `Subject Matrix ${crypto.randomUUID().slice(0, 6)}`,
      arabicName: 'المادة الاختبارية',
      code: `SUB-MTRX-${crypto.randomUUID().slice(0, 6)}`,
    })
    .returning();

  const [examRow] = await db
    .insert(exams)
    .values({
      slug: `exam-matrix-${crypto.randomUUID()}`,
      title: 'Storage Matrix Test Exam',
      program: 'BAC',
      year: 2025,
      subjectId: subRow.id,
      publicationStatus: 'PUBLISHED',
      verificationStatus: 'VERIFIED',
    })
    .returning();

  trackedExamIds.add(examRow.id);
  return examRow.id;
}

async function cleanupStorageMatrixArtifacts() {
  const uids = Array.from(trackedUids);
  const examIds = Array.from(trackedExamIds);
  const docIds = Array.from(trackedDocIds);

  if (docIds.length > 0) {
    await db.delete(examSolutions).where(inArray(examSolutions.solutionDocumentId, docIds));
    await db.delete(documents).where(inArray(documents.id, docIds));
  }

  if (examIds.length > 0) {
    await db.delete(exams).where(inArray(exams.id, examIds));
  }

  if (uids.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.actorUid, uids));
    await db.delete(studentProfiles).where(inArray(studentProfiles.profileUid, uids));
    await db.delete(profiles).where(inArray(profiles.uid, uids));
  }

  for (const tmpDir of trackedTempDirs) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

async function runTest(name: string, fn: () => Promise<string | void>) {
  try {
    const details = await fn();
    console.log(`PASS: Storage Matrix — ${name}${details ? ` (${details})` : ''}`);
  } catch (err) {
    console.error(`FAIL: Storage Matrix — ${name}:`, err);
    throw err;
  }
}

async function main() {
  console.log('=== [STORAGE FAILURE MATRIX] tests/storage-failure-matrix.test.ts ===');
  await initializeQaEnvironmentAndPreflight();
  await setupIsolatedQaDatabase();

  const validPdfBase64 = Buffer.from(
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources <<>> >>\nendobj\nxref\n0 4\n0000000000 65535 f\n0000000010 00000 n\n0000000068 00000 n\n0000000133 00000 n\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n225\n%%EOF'
  ).toString('base64');

  try {
    // 1. DB Insert Succeeds & File Promotion Fails (Post-DB insert staging file failure)
    await runTest('DB insert succeeds and file promotion fails -> 100% rollback & temp unlinked', async () => {
      const adminUid = await createEphemeralAdmin();
      const examId = await createTestExam(adminUid);
      const storageRoot = makeTempStorageRoot();
      const origRoot = process.env.DOCUMENT_STORAGE_ROOT;
      process.env.DOCUMENT_STORAGE_ROOT = storageRoot;

      try {
        await assert.rejects(
          async () => {
            await uploadAndLinkExamPdf(
              {
                examId,
                target: 'ORIGINAL_EXAM',
                fileBase64: validPdfBase64,
                originalFilename: 'matrix-test-1.pdf',
                actorUid: adminUid,
                visibility: 'PUBLIC',
              },
              {
                beforeFilePromoteHook: () => {
                  throw new Error('SIMULATED_STAGING_PROMOTION_FAILURE');
                },
              }
            );
          },
          (err: any) => {
            const msg = `${err?.message || ''} ${err?.cause?.message || ''}`;
            return msg.includes('SIMULATED_STAGING_PROMOTION_FAILURE');
          }
        );

        // Verify zero orphan files in storageRoot
        const entries = fs.readdirSync(storageRoot);
        assert.equal(entries.length, 0, 'Storage root must contain 0 files after staging failure');

        // Verify zero document rows in DB for matrix-test-1.pdf
        const dbDocs = await db.select().from(documents).where(eq(documents.originalFilename, 'matrix-test-1.pdf'));
        assert.equal(dbDocs.length, 0, 'Database must contain 0 document rows after rollback');
      } finally {
        if (origRoot !== undefined) process.env.DOCUMENT_STORAGE_ROOT = origRoot;
        else delete process.env.DOCUMENT_STORAGE_ROOT;
      }
    });

    // 2. File Promotion Succeeds & DB Commit Fails (Post-rename DB failure)
    await runTest('File promotion succeeds and DB commit fails -> promoted file unlinked & 100% DB rollback', async () => {
      const adminUid = await createEphemeralAdmin();
      const examId = await createTestExam(adminUid);
      const storageRoot = makeTempStorageRoot();
      const origRoot = process.env.DOCUMENT_STORAGE_ROOT;
      process.env.DOCUMENT_STORAGE_ROOT = storageRoot;

      try {
        await assert.rejects(
          async () => {
            await uploadAndLinkExamPdf(
              {
                examId,
                target: 'ORIGINAL_EXAM',
                fileBase64: validPdfBase64,
                originalFilename: 'matrix-test-2.pdf',
                actorUid: adminUid,
                visibility: 'PUBLIC',
              },
              {
                beforeCommitHook: () => {
                  throw new Error('SIMULATED_DB_COMMIT_FAILURE_POST_RENAME');
                },
              }
            );
          },
          (err: any) => {
            const msg = `${err?.message || ''} ${err?.cause?.message || ''}`;
            return msg.includes('SIMULATED_DB_COMMIT_FAILURE_POST_RENAME');
          }
        );

        // Verify promoted file unlinked from storageRoot (zero orphan files on disk)
        const entries = fs.readdirSync(storageRoot);
        assert.equal(entries.length, 0, 'Promoted file must be unlinked after post-rename DB failure');

        // Verify zero document rows in DB
        const dbDocs = await db.select().from(documents).where(eq(documents.originalFilename, 'matrix-test-2.pdf'));
        assert.equal(dbDocs.length, 0);
      } finally {
        if (origRoot !== undefined) process.env.DOCUMENT_STORAGE_ROOT = origRoot;
        else delete process.env.DOCUMENT_STORAGE_ROOT;
      }
    });

    // 3. File Delete Succeeds & DB Delete Fails -> Idempotent retry & zero orphan references
    await runTest('File delete succeeds and DB delete fails -> DB rollback & idempotent deletion retry', async () => {
      const adminUid = await createEphemeralAdmin();
      const storageRoot = makeTempStorageRoot();
      const origRoot = process.env.DOCUMENT_STORAGE_ROOT;
      process.env.DOCUMENT_STORAGE_ROOT = storageRoot;

      try {
        const saved = await saveValidatedPdfDocument({
          uploadedByUid: adminUid,
          originalFilename: 'matrix-test-3.pdf',
          fileBase64: validPdfBase64,
          visibility: 'PUBLIC',
        });
        trackedDocIds.add(saved.id);

        // Simulate DB failure during deletion
        await assert.rejects(
          async () => {
            await deleteDocumentForAdmin(saved.id, adminUid, {
              beforeCommitHook: () => {
                throw new Error('SIMULATED_DB_DELETE_FAILURE');
              },
            });
          },
          (err: any) => {
            const msg = `${err?.message || ''} ${err?.cause?.message || ''}`;
            return msg.includes('SIMULATED_DB_DELETE_FAILURE');
          }
        );

        // Document row still exists in DB
        const [docStillInDb] = await db.select().from(documents).where(eq(documents.id, saved.id));
        assert.ok(docStillInDb);

        // Idempotent second delete run succeeds cleanly
        const deletedSecond = await deleteDocumentForAdmin(saved.id, adminUid);
        assert.equal(deletedSecond, true);

        const [docAfterSecond] = await db.select().from(documents).where(eq(documents.id, saved.id));
        assert.equal(docAfterSecond, undefined, 'Document row must be deleted from DB');
      } finally {
        if (origRoot !== undefined) process.env.DOCUMENT_STORAGE_ROOT = origRoot;
        else delete process.env.DOCUMENT_STORAGE_ROOT;
      }
    });

    // 4. Idempotent Orphaned File Cleanup (Ran twice with zero side effects on 2nd run)
    await runTest('Idempotent orphaned file cleanup -> 2nd run returns 0 orphans and 0 side effects', async () => {
      const storageRoot = makeTempStorageRoot();

      // Create orphan temp and orphan pdf files on disk
      const orphanUuid1 = crypto.randomUUID();
      const orphanUuid2 = crypto.randomUUID();
      const orphanTmpPath = path.join(storageRoot, `${orphanUuid1}.pdf.tmp`);
      const orphanPdfPath = path.join(storageRoot, `${orphanUuid2}.pdf`);
      fs.writeFileSync(orphanTmpPath, 'stale staging data', 'utf8');
      fs.writeFileSync(orphanPdfPath, '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF', 'utf8');

      // Backdate mtimes so cutoff (gracePeriodMs=0) picks them up
      const oldTime = new Date(Date.now() - 600_000);
      fs.utimesSync(orphanTmpPath, oldTime, oldTime);
      fs.utimesSync(orphanPdfPath, oldTime, oldTime);

      // First run: cleans up 2 orphans
      const run1 = await reconcileOrphanedDocumentFiles({
        gracePeriodMs: 0,
        storageRootOverride: storageRoot,
      });
      assert.equal(run1.removedTempFiles.length, 1);
      assert.equal(run1.removedOrphanPdfFiles.length, 1);

      // Second run on exact same directory: 0 orphans found, 0 side effects
      const run2 = await reconcileOrphanedDocumentFiles({
        gracePeriodMs: 0,
        storageRootOverride: storageRoot,
      });
      assert.equal(run2.removedTempFiles.length, 0);
      assert.equal(run2.removedOrphanPdfFiles.length, 0);
      assert.equal(run2.removedSymlinks.length, 0);
      assert.equal(run2.missingDiskFiles.length, 0);
    });

    // 5. Shared POSIX Mount Failure
    await runTest('Shared POSIX mount failure -> throws 503 DOCUMENT_STORAGE_UNAVAILABLE without path leaks', async () => {
      const missingMountPath = path.join(os.tmpdir(), `nonexistent-mount-${crypto.randomUUID()}`);

      await assert.rejects(
        async () => {
          await verifyDocumentStorageWritable({
            storageRootOverride: missingMountPath,
            requirePreexistingDir: true,
          });
        },
        (err: Error) =>
          err instanceof DocumentStorageError &&
          err.statusCode === 503 &&
          err.code === 'DOCUMENT_STORAGE_UNAVAILABLE' &&
          !err.message.includes(missingMountPath) // Path not leaked in public message
      );
    });

    // 6. Local storage mode with >1 production replica
    await runTest('Local storage mode with >1 production replica -> fails fast at startup', async () => {
      assert.throws(
        () =>
          validateStartupEnvironment({
            NODE_ENV: 'production',
            PORT: '3000',
            APP_URL: 'https://fahamni.edu.dz',
            SQL_HOST: '10.0.0.5',
            SQL_USER: 'fahamni_app',
            SQL_PASSWORD: 'super-strong-prod-password',
            SQL_DB_NAME: 'fahamni',
            SQL_SSL: 'require',
            DOCUMENT_STORAGE_MODE: 'single_replica_local',
            DEPLOYMENT_REPLICAS: '2',
            GEMINI_API_KEY: 'AIzaSyTestFakeProductionServerKeyValue999',
          }),
        (err: Error) =>
          err instanceof StartupConfigError &&
          err.missingOrInvalid.some((m) => m.includes('Multi-replica production deployments'))
      );
    });

    // 7. Atomic Metadata & Visibility Integrity
    await runTest('Atomic metadata & visibility integrity -> zero partial metadata states', async () => {
      const adminUid = await createEphemeralAdmin();
      const storageRoot = makeTempStorageRoot();
      const origRoot = process.env.DOCUMENT_STORAGE_ROOT;
      process.env.DOCUMENT_STORAGE_ROOT = storageRoot;

      try {
        const saved = await saveValidatedPdfDocument({
          uploadedByUid: adminUid,
          originalFilename: 'atomic-metadata.pdf',
          fileBase64: validPdfBase64,
          visibility: 'PUBLIC',
        });
        trackedDocIds.add(saved.id);

        assert.equal(saved.visibility, 'PUBLIC');
        assert.equal(saved.mimeType, 'application/pdf');
        assert.ok(saved.sizeBytes > 0);
        assert.ok(saved.sha256Checksum && saved.sha256Checksum.length === 64);

        // Verify DB row matches returned object exactly
        const [dbDoc] = await db.select().from(documents).where(eq(documents.id, saved.id));
        assert.equal(dbDoc.visibility, 'PUBLIC');
        assert.equal(dbDoc.mimeType, 'application/pdf');
        assert.equal(dbDoc.sizeBytes, saved.sizeBytes);
        assert.equal(dbDoc.sha256Checksum, saved.sha256Checksum);
      } finally {
        if (origRoot !== undefined) process.env.DOCUMENT_STORAGE_ROOT = origRoot;
        else delete process.env.DOCUMENT_STORAGE_ROOT;
      }
    });

    console.log('ALL STORAGE FAILURE MATRIX CHECKS PASSED.');
  } finally {
    const allUids = Array.from(trackedUids);
    await cleanupStorageMatrixArtifacts();

    if (allUids.length > 0) {
      const remainingProfiles = await db
        .select({ uid: profiles.uid })
        .from(profiles)
        .where(inArray(profiles.uid, allUids));
      assert.equal(remainingProfiles.length, 0, 'All ephemeral test profiles must be cleaned up 100%');
    }
  }
}

main().catch((err) => {
  console.error('Storage failure matrix test failed:', err);
  process.exit(1);
});
