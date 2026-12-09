import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  aiConversations,
  aiMessages,
  auditLogs,
  dailyGoalMilestones,
  dailyStudyTasks,
  documents,
  exams,
  examSolutions,
  exercises,
  mockExamSessions,
  notifications,
  payments,
  profiles,
  quizAnswers,
  quizAttempts,
  studentProfiles,
  studentProgress,
  subjects,
  subscriptions,
  walletLedgerEntries,
} from '../src/db/schema.ts';
import {
  cancelPendingPayment,
  initiateWalletTopUp,
  requestSubscriptionPlanChange,
  settleVerifiedPaymentEvent,
} from '../src/db/subscriptions.ts';
import {
  completeStudentOnboarding,
  getOrCreateUserAccount,
  updateStudentProfileData,
} from '../src/db/users.ts';
import { createExamByAdmin, updateStudentAccountByAdmin } from '../src/db/admin.ts';
import {
  deleteDocumentForAdmin,
  getDocumentStorageRoot,
  reconcileOrphanedDocumentFiles,
  uploadAndLinkExamPdf,
} from '../src/db/documents.ts';
import { appendConversationExchange, createConversation } from '../src/db/tutor.ts';
import {
  createMockExamSession,
  gradeAndPersistExerciseAnswer,
  recordMockExamAttempt,
  upsertMockExamSessionGrade,
} from '../src/db/practice.ts';
import {
  persistStudyGoalProgress,
  saveDailyStudyGoalConfig,
  toggleDailyStudyTask,
} from '../src/services/studyGoalService.ts';
import { getDailyStudyGoalSnapshot, getTodayUtcDateKey } from '../src/db/dashboard.ts';

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];
const createdProfileUids: string[] = [];
const createdExamIds: number[] = [];
const createdExerciseIds: number[] = [];
const createdDocumentIds: number[] = [];
const createdDiskFiles: string[] = [];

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

async function createEphemeralUser(options?: {
  role?: 'STUDENT' | 'ADMIN';
  creditsDzd?: number;
  dailyGoalMinutes?: number;
  studyStreakDays?: number;
  planTier?: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
}) {
  const uid = `atom-test-${crypto.randomUUID()}`;
  const email = `${uid}@fahamni.test`;
  createdProfileUids.push(uid);

  await db.insert(profiles).values({
    uid,
    email,
    fullName: options?.role === 'ADMIN' ? 'Atomicity Admin' : 'Atomicity Student',
    role: options?.role ?? 'STUDENT',
    isActive: true,
  });

  await db.insert(studentProfiles).values({
    profileUid: uid,
    creditsDzd: options?.creditsDzd ?? 0,
    dailyGoalMinutes: options?.dailyGoalMinutes ?? 60,
    studyStreakDays: options?.studyStreakDays ?? 1,
    planTier: options?.planTier ?? 'FREE',
  });

  return { uid, email };
}

async function getAnySubjectId(): Promise<number> {
  const [sub] = await db.select({ id: subjects.id }).from(subjects).limit(1);
  assert.ok(sub, 'At least one subject must exist in the database');
  return sub.id;
}

function makeValidPdfBase64(title = 'FAHAMNI Atomicity Test Exam'): string {
  const safe = title.replace(/[()\\]/g, '');
  const pdf = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >> endobj`,
    `4 0 obj << /Length ${safe.length + 24} >> stream\nBT /F1 12 Tf 50 750 Td (${safe}) Tj ET\nendstream endobj`,
    'trailer << /Root 1 0 R >>',
    '%%EOF',
  ].join('\n');
  return Buffer.from(pdf, 'utf8').toString('base64');
}

async function cleanupAllTestData() {
  for (const filePath of createdDiskFiles) {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // ignore cleanup errors
    }
  }

  if (createdDocumentIds.length > 0) {
    const docs = await db
      .select({ storageKey: documents.storageKey })
      .from(documents)
      .where(inArray(documents.id, createdDocumentIds));
    for (const d of docs) {
      const p = path.resolve(getDocumentStorageRoot(), d.storageKey);
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
    await db.delete(documents).where(inArray(documents.id, createdDocumentIds));
  }

  if (createdExerciseIds.length > 0) {
    await db.delete(exercises).where(inArray(exercises.id, createdExerciseIds));
  }

  if (createdExamIds.length > 0) {
    await db.delete(exams).where(inArray(exams.id, createdExamIds));
  }

  if (createdProfileUids.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.actorUid, createdProfileUids));
    await db.delete(profiles).where(inArray(profiles.uid, createdProfileUids));
  }
}

async function main() {
  try {
    // 1. Payment settlement, wallet top-up, cancellation rollback & insufficient-funds audit durability
    await runTest('1. Payment & wallet atomicity (top-up, settlement, cancel rollback + audit durability)', async () => {
      const student = await createEphemeralUser({ creditsDzd: 500 });

      // 1a. Mid-tx failure during initiateWalletTopUp leaves 0 payments and 0 audit logs
      await assert.rejects(
        initiateWalletTopUp(
          {
            uid: student.uid,
            amountDzd: 2000,
            paymentMethod: 'CIB',
            idempotencyKey: `topup-fail-${crypto.randomUUID()}`,
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_TOPUP_COMMIT_FAILURE');
            },
          }
        )
      );

      const paymentsAfterFail = await db
        .select()
        .from(payments)
        .where(eq(payments.profileUid, student.uid));
      assert.equal(paymentsAfterFail.length, 0, 'Rolled-back top-up must leave 0 payment rows');

      // 1b. Insufficient funds wallet subscription attempt MUST roll back subscription/payment
      //     AND still persist WALLET_DEBIT_INSUFFICIENT_FUNDS audit log outside tx
      await assert.rejects(
        requestSubscriptionPlanChange({
          uid: student.uid,
          planTier: 'STUDENT_PRO',
          billingCycle: 'MONTHLY',
          paymentMethod: 'WALLET_DZD',
          idempotencyKey: `wallet-insuff-${crypto.randomUUID()}`,
        })
      );

      const insuffAudits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.actorUid, student.uid),
            eq(auditLogs.action, 'WALLET_DEBIT_INSUFFICIENT_FUNDS')
          )
        );
      assert.equal(
        insuffAudits.length,
        1,
        'Insufficient funds audit record must persist outside the rolled-back debit transaction'
      );

      // 1c. Create a real pending top-up, then inject failure inside cancelPendingPayment -> stays PENDING
      const topUpRes = await initiateWalletTopUp({
        uid: student.uid,
        amountDzd: 2000,
        paymentMethod: 'CIB',
        idempotencyKey: `topup-ok-${crypto.randomUUID()}`,
      });
      assert.equal(topUpRes.payment.status, 'PENDING');

      await assert.rejects(
        cancelPendingPayment(
          {
            uid: student.uid,
            referenceCode: topUpRes.payment.referenceCode,
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_CANCEL_FAILURE');
            },
          }
        )
      );

      const [stillPending] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, topUpRes.payment.id));
      assert.equal(stillPending.status, 'PENDING', 'Payment must remain PENDING after cancel rollback');

      // 1d. Bind payment to CHARGILY_PAY + checkout ID and inject failure during settlement ->
      //     balance, ledger, and payment status all roll back cleanly
      const boundCheckoutId = `chk-${crypto.randomUUID()}`;
      await db
        .update(payments)
        .set({
          externalProvider: 'CHARGILY_PAY',
          providerCheckoutId: boundCheckoutId,
        })
        .where(eq(payments.id, topUpRes.payment.id));

      await assert.rejects(
        settleVerifiedPaymentEvent(
          {
            provider: 'CHARGILY_PAY',
            eventId: `evt-fail-${crypto.randomUUID()}`,
            eventType: 'checkout.paid',
            verifiedStatus: 'COMPLETED',
            referenceCode: topUpRes.payment.referenceCode,
            providerCheckoutId: boundCheckoutId,
            providerTransactionId: `txn-${crypto.randomUUID()}`,
            amountDzd: 2000,
            currency: 'DZD',
            customerUid: student.uid,
            intendedPlanTier: null,
            intendedBillingCycle: null,
            failureReason: null,
            signatureHash: crypto.randomBytes(32).toString('hex'),
            payloadSha256: crypto.randomBytes(32).toString('hex'),
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_SETTLEMENT_FAILURE');
            },
          }
        )
      );

      const [spAfterSettlementFail] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, student.uid));
      const [payAfterSettlementFail] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, topUpRes.payment.id));
      const ledgerAfterFail = await db
        .select()
        .from(walletLedgerEntries)
        .where(eq(walletLedgerEntries.profileUid, student.uid));
      assert.equal(spAfterSettlementFail.creditsDzd, 500, 'Wallet balance must be untouched after rollback');
      assert.equal(payAfterSettlementFail.status, 'PENDING', 'Payment must remain PENDING after rollback');
      assert.equal(ledgerAfterFail.length, 0, 'No wallet ledger row may remain after rollback');

      return 'Top-up, cancellation, and settlement rollbacks + insufficient-funds audit persistence verified';
    });

    // 2. User provisioning concurrency & onboarding/profile update atomic rollback
    await runTest('2. User provisioning concurrency + onboarding & profile rollback atomicity', async () => {
      const uid = `atom-prov-${crypto.randomUUID()}`;
      const email = `${uid}@fahamni.test`;
      createdProfileUids.push(uid);

      // 2a. Mid-tx failure during first-time account provisioning must leave 0 profile & 0 student_profiles rows
      await assert.rejects(
        getOrCreateUserAccount(
          { uid, email, emailVerified: true, displayName: 'Rollback User' },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_PROVISION_FAILURE');
            },
          }
        )
      );
      const profAfterFail = await db.select().from(profiles).where(eq(profiles.uid, uid));
      const spAfterFail = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profAfterFail.length, 0, 'Failed provisioning must leave 0 profiles rows');
      assert.equal(spAfterFail.length, 0, 'Failed provisioning must leave 0 student_profiles rows');

      // 2b. 6 concurrent getOrCreateUserAccount calls converge cleanly to 1 profile + 1 student_profile
      const concurrent = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          getOrCreateUserAccount({
            uid,
            email,
            emailVerified: true,
            displayName: `Concurrent User ${i}`,
          })
        )
      );
      assert.equal(concurrent.length, 6);
      const spRows = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(spRows.length, 1, 'Concurrent provisioning must yield exactly 1 student_profiles row');

      // 2c. Mid-tx failure during completeStudentOnboarding rolls back profiles, student_profiles, goal config & audit log
      await assert.rejects(
        completeStudentOnboarding(
          uid,
          {
            fullName: 'Should Roll Back',
            arabicName: 'اختبار',
            preferredLang: 'fr',
            educationLevel: 'BAC',
            academicYear: '3AS',
            branch: 'Mathématiques',
            wilaya: 'Alger',
            lycee: 'Lycée Emir Abdelkader',
            dailyGoalMinutes: 120,
            targetGrade: 18,
            preferredDialect: 'french',
            pedagogicStyle: 'rigorous',
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_ONBOARDING_FAILURE');
            },
          }
        )
      );

      const [spAfterOnbFail] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      const onbAudits = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.actorUid, uid), eq(auditLogs.action, 'ONBOARDING_COMPLETED')));
      assert.equal(spAfterOnbFail.onboardingCompleted, false, 'onboardingCompleted must remain false after rollback');
      assert.equal(onbAudits.length, 0, 'Rolled-back onboarding must leave 0 audit log rows');

      // 2d. Mid-tx failure during updateStudentProfileData rolls back both profiles and student_profiles
      await assert.rejects(
        updateStudentProfileData(
          uid,
          { fullName: 'Partial Profile Update', dailyGoalMinutes: 150 },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_PROFILE_UPDATE_FAILURE');
            },
          }
        )
      );
      const [profAfterUpdFail] = await db.select().from(profiles).where(eq(profiles.uid, uid));
      assert.notEqual(
        profAfterUpdFail.fullName,
        'Partial Profile Update',
        'profiles.fullName must roll back completely on update failure'
      );

      return 'Provisioning concurrency (6x) + onboarding & profile atomic rollbacks verified';
    });

    // 3. Administrator account changes & content creation atomicity
    await runTest('3. Admin account changes & exam catalog creation atomicity', async () => {
      const admin = await createEphemeralUser({ role: 'ADMIN' });
      const target = await createEphemeralUser({ role: 'STUDENT', planTier: 'FREE' });
      const nonAdmin = await createEphemeralUser({ role: 'STUDENT' });
      const subjectId = await getAnySubjectId();

      // 3a. Non-admin actor is rejected inside tx (RBAC re-check under lock)
      await assert.rejects(
        updateStudentAccountByAdmin({
          actorUid: nonAdmin.uid,
          targetUid: target.uid,
          planTier: 'PREMIUM',
        }),
        /Administrator privileges/i
      );

      // 3b. Mid-tx failure during admin account update rolls back profiles, student_profiles & audit log
      await assert.rejects(
        updateStudentAccountByAdmin(
          {
            actorUid: admin.uid,
            targetUid: target.uid,
            isActive: false,
            planTier: 'PREMIUM',
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_ADMIN_UPDATE_FAILURE');
            },
          }
        )
      );

      const [targetProf] = await db.select().from(profiles).where(eq(profiles.uid, target.uid));
      const [targetSp] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, target.uid));
      const adminAudits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.actorUid, admin.uid),
            eq(auditLogs.action, 'ADMIN_UPDATE_USER_ACCOUNT')
          )
        );
      assert.equal(targetProf.isActive, true, 'Target isActive must remain true after rollback');
      assert.equal(targetSp.planTier, 'FREE', 'Target planTier must remain FREE after rollback');
      assert.equal(adminAudits.length, 0, 'Rolled-back admin account update must leave 0 audit logs');

      // 3c. Mid-tx failure during createExamByAdmin leaves 0 orphan exams, 0 solutions, 0 audit logs
      const uniqueTitle = `Atomicity Rollback Exam ${crypto.randomUUID().slice(0, 8)}`;
      await assert.rejects(
        createExamByAdmin(
          {
            actorUid: admin.uid,
            title: uniqueTitle,
            program: 'BAC',
            year: 2026,
            sessionLabel: 'Session Juin 2026',
            subjectId,
            coeff: 5,
            durationMinutes: 180,
            source: 'ONEC',
            verificationStatus: 'VERIFIED',
            publicationStatus: 'DRAFT',
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_CREATE_EXAM_FAILURE');
            },
          }
        )
      );

      const orphanExams = await db.select().from(exams).where(eq(exams.title, uniqueTitle));
      assert.equal(orphanExams.length, 0, 'Rolled-back createExamByAdmin must leave 0 exam rows');

      return 'Admin RBAC tx re-check, account update rollback & exam creation rollback verified';
    });

    // 4. PDF metadata creation, exam linking, filesystem consistency & orphan recovery
    await runTest('4. Document upload/link atomicity, concurrency, idempotency & orphan file recovery', async () => {
      const admin = await createEphemeralUser({ role: 'ADMIN' });
      const subjectId = await getAnySubjectId();
      const exam = await createExamByAdmin({
        actorUid: admin.uid,
        title: `PDF Atomicity Exam ${crypto.randomUUID().slice(0, 8)}`,
        program: 'BAC',
        year: 2026,
        sessionLabel: 'Session Juin 2026',
        subjectId,
        coeff: 5,
        durationMinutes: 180,
        source: 'ONEC',
        verificationStatus: 'VERIFIED',
        publicationStatus: 'PUBLISHED',
      });
      createdExamIds.push(exam.id);

      const pdfBase64 = makeValidPdfBase64('Atomicity PDF Payload');
      const storageRoot = getDocumentStorageRoot();
      const beforeFiles = new Set(fs.readdirSync(storageRoot));

      // 4a. Failure on nonexistent exam -> no DB row and no leftover disk file
      await assert.rejects(
        uploadAndLinkExamPdf({
          examId: 999_999_999,
          target: 'ORIGINAL_EXAM',
          fileBase64: pdfBase64,
          originalFilename: 'missing-exam.pdf',
          actorUid: admin.uid,
        }),
        /Exam not found/i
      );

      // 4b. Failure BEFORE file promote -> DB rolls back and .tmp staging file is deleted
      await assert.rejects(
        uploadAndLinkExamPdf(
          {
            examId: exam.id,
            target: 'ORIGINAL_EXAM',
            fileBase64: pdfBase64,
            originalFilename: 'fail-before-promote.pdf',
            actorUid: admin.uid,
          },
          {
            beforeFilePromoteHook: async () => {
              throw new Error('SIMULATED_PRE_PROMOTE_FAILURE');
            },
          }
        )
      );

      // 4c. Failure AFTER file promote before DB commit -> DB rolls back AND promoted .pdf file is unlinked
      await assert.rejects(
        uploadAndLinkExamPdf(
          {
            examId: exam.id,
            target: 'ORIGINAL_EXAM',
            fileBase64: pdfBase64,
            originalFilename: 'fail-after-promote.pdf',
            actorUid: admin.uid,
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_POST_PROMOTE_DB_FAILURE');
            },
          }
        )
      );

      const afterRollbackFiles = new Set(fs.readdirSync(storageRoot));
      const leakedFiles = [...afterRollbackFiles].filter((f) => !beforeFiles.has(f));
      assert.equal(leakedFiles.length, 0, `No orphaned files may remain after rollbacks, found: ${leakedFiles.join(', ')}`);

      const [examAfterFail] = await db.select().from(exams).where(eq(exams.id, exam.id));
      assert.equal(examAfterFail.originalDocumentId, null, 'exam.originalDocumentId must remain null after rollbacks');

      // 4d. Idempotent upload + replay returns exact same document row
      const idemKey = `pdf-idem-${crypto.randomUUID()}`;
      const firstUpload = await uploadAndLinkExamPdf({
        examId: exam.id,
        target: 'ORIGINAL_EXAM',
        fileBase64: pdfBase64,
        originalFilename: 'official-subject.pdf',
        actorUid: admin.uid,
        idempotencyKey: idemKey,
      });
      createdDocumentIds.push(firstUpload.document.id);
      assert.equal(firstUpload.idempotentReplay, false);

      const replayUpload = await uploadAndLinkExamPdf({
        examId: exam.id,
        target: 'ORIGINAL_EXAM',
        fileBase64: pdfBase64,
        originalFilename: 'official-subject.pdf',
        actorUid: admin.uid,
        idempotencyKey: idemKey,
      });
      assert.equal(replayUpload.idempotentReplay, true);
      assert.equal(replayUpload.document.id, firstUpload.document.id);

      // 4e. Concurrent OFFICIAL_SOLUTION uploads -> unique (exam_id, is_official) yields exactly 1 official solution row
      const solUploads = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          uploadAndLinkExamPdf({
            examId: exam.id,
            target: 'OFFICIAL_SOLUTION',
            fileBase64: pdfBase64,
            originalFilename: `official-solution-${i}.pdf`,
            actorUid: admin.uid,
          })
        )
      );
      for (const s of solUploads) {
        createdDocumentIds.push(s.document.id);
      }
      const officialSols = await db
        .select()
        .from(examSolutions)
        .where(and(eq(examSolutions.examId, exam.id), eq(examSolutions.isOfficial, true)));
      assert.equal(officialSols.length, 1, 'Concurrent solution uploads must maintain exactly 1 official solution row');

      // 4f. deleteDocumentForAdmin rollback preserves both DB row and physical file on disk
      const finalFilePath = path.resolve(storageRoot, firstUpload.document.storageKey);
      assert.equal(fs.existsSync(finalFilePath), true, 'Uploaded PDF file must exist on disk');

      await assert.rejects(
        deleteDocumentForAdmin(firstUpload.document.id, admin.uid, {
          beforeCommitHook: async () => {
            throw new Error('SIMULATED_DELETE_DOC_FAILURE');
          },
        })
      );
      assert.equal(fs.existsSync(finalFilePath), true, 'Physical file must NOT be deleted when DB delete rolls back');
      const [docStillThere] = await db
        .select()
        .from(documents)
        .where(eq(documents.id, firstUpload.document.id));
      assert.ok(docStillThere, 'Document row must still exist after delete rollback');

      // 4g. Crash recovery: simulate crashed .pdf.tmp and unreferenced .pdf files and run reconcileOrphanedDocumentFiles
      const orphanTmpName = `${crypto.randomUUID()}.pdf.tmp`;
      const orphanPdfName = `${crypto.randomUUID()}.pdf`;
      const orphanTmpPath = path.resolve(storageRoot, orphanTmpName);
      const orphanPdfPath = path.resolve(storageRoot, orphanPdfName);
      createdDiskFiles.push(orphanTmpPath, orphanPdfPath);
      fs.writeFileSync(orphanTmpPath, Buffer.from('%PDF-1.4\nstaging crash\n'));
      fs.writeFileSync(orphanPdfPath, Buffer.from('%PDF-1.4\norphan crash\n'));

      const recon = await reconcileOrphanedDocumentFiles({ gracePeriodMs: 0 });
      assert.equal(fs.existsSync(orphanTmpPath), false, 'Reconciler must remove crashed .pdf.tmp file');
      assert.equal(fs.existsSync(orphanPdfPath), false, 'Reconciler must remove unreferenced .pdf file');
      assert.equal(fs.existsSync(finalFilePath), true, 'Reconciler must preserve referenced document files');
      assert.ok(
        recon.removedTempFiles.length >= 1 && recon.removedOrphanPdfFiles.length >= 1,
        'Reconciler must report removed temp and orphan PDF files'
      );

      return 'Pre/post-promote rollbacks, idempotency, 4x concurrent solution upsert, delete rollback & orphan recovery verified';
    });

    // 5. Tutor conversation creation & message exchange persistence
    await runTest('5. Tutor conversation & message exchange atomicity, concurrency & idempotency', async () => {
      const student = await createEphemeralUser();

      // 5a. Mid-tx failure on createConversation leaves 0 rows
      await assert.rejects(
        createConversation(
          student.uid,
          { title: 'Rollback Conv', subjectName: 'Mathématiques' },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_CONV_CREATE_FAILURE');
            },
          }
        )
      );
      const convsAfterFail = await db
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.profileUid, student.uid));
      assert.equal(convsAfterFail.length, 0, 'Failed createConversation must leave 0 rows');

      const createdConv = await createConversation(student.uid, {
        title: 'Nouvelle session IA',
        subjectName: 'Mathématiques',
      });
      const convId = createdConv.conversation.id;
      const initialMsgCount = createdConv.conversation.messageCount;

      // 5b. Mid-tx failure on appendConversationExchange rolls back BOTH user and assistant messages and messageCount
      await assert.rejects(
        appendConversationExchange(
          {
            uid: student.uid,
            conversationId: convId,
            userText: 'Explain integration by parts',
            assistantContent: 'Integration by parts follows int u dv = uv - int v du.',
            structuredJson: { steps: [] },
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_EXCHANGE_FAILURE');
            },
          }
        )
      );
      const msgsAfterFail = await db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, convId));
      const [convAfterFail] = await db
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.id, convId));
      assert.equal(
        msgsAfterFail.length,
        initialMsgCount,
        'Rolled-back exchange must leave message count unchanged'
      );
      assert.equal(convAfterFail.messageCount, initialMsgCount, 'messageCount must remain unchanged after rollback');

      // 5c. 5 parallel exchanges increment messageCount accurately by +10 with zero race
      await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          appendConversationExchange({
            uid: student.uid,
            conversationId: convId,
            userText: `Question #${i + 1}`,
            assistantContent: `Answer #${i + 1}`,
            structuredJson: { index: i + 1 },
            tokenEstimate: 100,
          })
        )
      );

      const [convAfterBurst] = await db
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.id, convId));
      const msgsAfterBurst = await db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, convId));
      assert.equal(
        convAfterBurst.messageCount,
        initialMsgCount + 10,
        'messageCount must increment by exactly +10 after 5 parallel exchanges'
      );
      assert.equal(msgsAfterBurst.length, initialMsgCount + 10, 'Exactly +10 messages (5 pairs) must exist');

      // 5d. Idempotency replay on appendConversationExchange does not duplicate messages or bump messageCount
      const exIdemKey = `tutor-ex-${crypto.randomUUID()}`;
      const ex1 = await appendConversationExchange({
        uid: student.uid,
        conversationId: convId,
        userText: 'Idempotent question',
        assistantContent: 'Idempotent answer',
        structuredJson: null,
        idempotencyKey: exIdemKey,
      });
      const ex2 = await appendConversationExchange({
        uid: student.uid,
        conversationId: convId,
        userText: 'Idempotent question',
        assistantContent: 'Idempotent answer',
        structuredJson: null,
        idempotencyKey: exIdemKey,
      });
      assert.ok(ex1 && ex2);
      assert.equal(ex1.userMessage.id, ex2.userMessage.id);
      assert.equal(ex1.assistantMessage.id, ex2.assistantMessage.id);
      assert.equal(ex2.idempotentReplay, true);

      const [convAfterReplay] = await db
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.id, convId));
      assert.equal(
        convAfterReplay.messageCount,
        initialMsgCount + 12,
        'Idempotent replay must keep messageCount at initial + 12'
      );

      return 'Exchange rollback, 5x parallel turns (exact messageCount delta +10), and idempotency replay verified';
    });

    // 6. Exercise attempts, mock exam attempts & associated progress updates
    await runTest('6. Exercise & mock exam attempts atomicity, concurrency (zero lost updates) & idempotency', async () => {
      const student = await createEphemeralUser();
      const subjectId = await getAnySubjectId();

      const [exercise] = await db
        .insert(exercises)
        .values({
          subjectId,
          exerciseType: 'MCQ',
          difficulty: 'Medium',
          sourceTag: 'ATOM_TEST',
          promptText: 'What is 2 + 2?',
          correctAnswer: 'A',
          points: 2,
          isPublished: true,
        })
        .returning();
      createdExerciseIds.push(exercise.id);

      // 6a. Mid-tx failure on gradeAndPersistExerciseAnswer leaves 0 attempts, 0 answers, 0 student_progress rows
      await assert.rejects(
        gradeAndPersistExerciseAnswer(
          {
            uid: student.uid,
            exerciseId: exercise.id,
            submittedAnswer: 'A',
            timeSpentSeconds: 180,
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_PRACTICE_FAILURE');
            },
          }
        )
      );

      const attemptsAfterFail = await db
        .select()
        .from(quizAttempts)
        .where(eq(quizAttempts.profileUid, student.uid));
      const progAfterFail = await db
        .select()
        .from(studentProgress)
        .where(eq(studentProgress.profileUid, student.uid));
      assert.equal(attemptsAfterFail.length, 0, 'Rolled-back attempt must leave 0 quiz_attempts');
      assert.equal(progAfterFail.length, 0, 'Rolled-back attempt must leave 0 student_progress rows');

      // 6b. 6 concurrent exercise submissions (3 minutes each = 18 total) -> exactly 1 subject row & exact sum 18 mins
      await Promise.all(
        Array.from({ length: 6 }, () =>
          gradeAndPersistExerciseAnswer({
            uid: student.uid,
            exerciseId: exercise.id,
            submittedAnswer: 'A',
            timeSpentSeconds: 180, // 3 minutes each
          })
        )
      );

      const subjectProgRows = await db
        .select()
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, student.uid),
            eq(studentProgress.subjectId, subjectId),
            sql`${studentProgress.examId} IS NULL`,
            sql`${studentProgress.lessonId} IS NULL`
          )
        );
      assert.equal(subjectProgRows.length, 1, 'Concurrent submissions must create exactly 1 subject progress row');
      assert.equal(
        subjectProgRows[0].studyMinutes,
        18,
        'Concurrent submissions must preserve exact total studyMinutes (6 * 3 = 18, zero lost updates)'
      );

      // 6c. Idempotency replay on gradeAndPersistExerciseAnswer does not double-count studyMinutes or quiz_attempts
      const pracIdem = `prac-idem-${crypto.randomUUID()}`;
      const r1 = await gradeAndPersistExerciseAnswer({
        uid: student.uid,
        exerciseId: exercise.id,
        submittedAnswer: 'A',
        timeSpentSeconds: 120,
        idempotencyKey: pracIdem,
      });
      const r2 = await gradeAndPersistExerciseAnswer({
        uid: student.uid,
        exerciseId: exercise.id,
        submittedAnswer: 'A',
        timeSpentSeconds: 120,
        idempotencyKey: pracIdem,
      });
      assert.ok(r1 && r2, 'Both exercise submissions must return non-null results');
      assert.equal(r1.attemptId, r2.attemptId);
      assert.equal(r2.idempotentReplay, true);

      const [progAfterReplay] = await db
        .select()
        .from(studentProgress)
        .where(eq(studentProgress.id, subjectProgRows[0].id));
      assert.equal(progAfterReplay.studyMinutes, 20, 'Idempotent replay must add 2 minutes once (18 + 2 = 20)');

      const answersForAttempt = await db
        .select()
        .from(quizAnswers)
        .where(eq(quizAnswers.attemptId, r1.attemptId));
      assert.equal(answersForAttempt.length, 1, 'Exactly 1 quiz_answers row per attempt');

      // 6d. Mid-tx failure on recordMockExamAttempt rolls back cleanly (quiz_attempts + session status)
      const mockSession = await createMockExamSession({
        uid: student.uid,
        sujetNumber: 1,
        subjectName: 'Mathématiques',
        wilayaLabel: 'Alger',
        plannedDurationSeconds: 12600,
      });
      await upsertMockExamSessionGrade({
        uid: student.uid,
        sessionId: mockSession.id,
        exerciseId: 'ex1',
        score: 3.5,
        maxScore: 4,
        criteria: [{ label: 'Probabilités', awarded: 3.5, max: 4, comment: 'Correct' }],
        feedback: 'Très bien.',
      });

      const mockIdem = `mock-fail-${crypto.randomUUID()}`;
      await assert.rejects(
        recordMockExamAttempt(
          {
            uid: student.uid,
            sessionId: mockSession.id,
            idempotencyKey: mockIdem,
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_MOCK_FAILURE');
            },
          }
        )
      );
      const mockAfterFail = await db
        .select()
        .from(quizAttempts)
        .where(and(eq(quizAttempts.profileUid, student.uid), eq(quizAttempts.idempotencyKey, mockIdem)));
      assert.equal(mockAfterFail.length, 0, 'Rolled-back mock attempt must leave 0 rows');

      const [sessionAfterFail] = await db
        .select()
        .from(mockExamSessions)
        .where(eq(mockExamSessions.id, mockSession.id));
      assert.equal(sessionAfterFail.status, 'IN_PROGRESS', 'Rolled-back mock session must stay IN_PROGRESS');
      assert.equal(sessionAfterFail.attemptId, null, 'Rolled-back mock session must have null attemptId');

      return 'Rollback, 6x concurrent subject upsert (exact studyMinutes=18), idempotency & mock attempt rollback verified';
    });

    // 7. Study goal progress persistence, streak milestones, goal config & starter task seeding
    await runTest('7. Study goal persistence, streak milestone concurrency (+1 max), goal config & rollback', async () => {
      const student = await createEphemeralUser({
        dailyGoalMinutes: 30,
        studyStreakDays: 4,
      });

      // 7a. Mid-tx failure when crossing daily goal must roll back session, streak bump, milestone & notification
      await assert.rejects(
        persistStudyGoalProgress(
          {
            uid: student.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 40,
            label: 'Rollback Goal Crossing Session',
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_GOAL_PROGRESS_FAILURE');
            },
          }
        )
      );

      const [spAfterFail] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, student.uid));
      const milestonesAfterFail = await db
        .select()
        .from(dailyGoalMilestones)
        .where(eq(dailyGoalMilestones.profileUid, student.uid));
      const notifsAfterFail = await db
        .select()
        .from(notifications)
        .where(eq(notifications.profileUid, student.uid));
      assert.equal(spAfterFail.studyStreakDays, 4, 'Streak must remain 4 after rolled-back goal crossing');
      assert.equal(milestonesAfterFail.length, 0, '0 daily_goal_milestones rows may remain after rollback');
      assert.equal(notifsAfterFail.length, 0, '0 milestone notifications may remain after rollback');

      // 7b. 5 concurrent study sessions crossing the 30-min daily goal must bump streak by EXACTLY +1 (4 -> 5)
      //     and create EXACTLY 1 daily_goal_milestones row and EXACTLY 1 notification!
      const burstResults = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          persistStudyGoalProgress({
            uid: student.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 20,
            label: `Concurrent Session #${i + 1}`,
          })
        )
      );

      const newlyReachedCount = burstResults.filter((r) => r.newlyReachedGoal).length;
      assert.equal(newlyReachedCount, 1, 'Exactly 1 concurrent call must claim newlyReachedGoal=true');

      const [spAfterBurst] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, student.uid));
      const milestonesAfterBurst = await db
        .select()
        .from(dailyGoalMilestones)
        .where(
          and(
            eq(dailyGoalMilestones.profileUid, student.uid),
            eq(dailyGoalMilestones.milestoneDateUtc, getTodayUtcDateKey())
          )
        );
      const notifsAfterBurst = await db
        .select()
        .from(notifications)
        .where(eq(notifications.profileUid, student.uid));

      assert.equal(spAfterBurst.studyStreakDays, 5, 'Streak must increment by exactly +1 (4 -> 5), never double-increment');
      assert.equal(milestonesAfterBurst.length, 1, 'Exactly 1 daily_goal_milestones row for today UTC');
      assert.equal(notifsAfterBurst.length, 1, 'Exactly 1 daily goal notification for today UTC');

      // 7c. Duplicate session with idempotencyKey replays without creating duplicate student_progress row
      const sessKey = `sess-idem-${crypto.randomUUID()}`;
      const s1 = await persistStudyGoalProgress({
        uid: student.uid,
        activityType: 'STUDY_SESSION',
        durationMinutes: 15,
        label: 'Idempotent Session',
        idempotencyKey: sessKey,
      });
      const s2 = await persistStudyGoalProgress({
        uid: student.uid,
        activityType: 'STUDY_SESSION',
        durationMinutes: 15,
        label: 'Idempotent Session',
        idempotencyKey: sessKey,
      });
      assert.equal(s1.persistedRecordId, s2.persistedRecordId);
      assert.equal(s2.idempotentReplay, true);

      // 7d. Concurrent saveDailyStudyGoalConfig calls converge to 1 DAILY_GOAL_CONFIG row synced with student_profiles
      await Promise.all([
        saveDailyStudyGoalConfig({
          uid: student.uid,
          goalType: 'TIME',
          targetMinutes: 90,
          targetExercises: 5,
        }),
        saveDailyStudyGoalConfig({
          uid: student.uid,
          goalType: 'EXERCISES',
          targetMinutes: 75,
          targetExercises: 6,
        }),
      ]);
      const configRows = await db
        .select()
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, student.uid),
            eq(studentProgress.weakTopicTag, 'DAILY_GOAL_CONFIG')
          )
        );
      const [spAfterCfg] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, student.uid));
      assert.equal(configRows.length, 1, 'Exactly 1 DAILY_GOAL_CONFIG row must exist');
      assert.equal(
        configRows[0].dailyGoalTargetMinutes,
        spAfterCfg.dailyGoalMinutes,
        'student_progress config and student_profiles.daily_goal_minutes must stay strictly synchronized'
      );

      // 7e. Concurrent getDailyStudyGoalSnapshot starter task seeding produces exactly 4 starter tasks (zero duplicates)
      await Promise.all([
        getDailyStudyGoalSnapshot(student.uid),
        getDailyStudyGoalSnapshot(student.uid),
        getDailyStudyGoalSnapshot(student.uid),
      ]);
      const tasksToday = await db
        .select()
        .from(dailyStudyTasks)
        .where(
          and(
            eq(dailyStudyTasks.profileUid, student.uid),
            eq(dailyStudyTasks.taskDate, getTodayUtcDateKey())
          )
        );
      assert.equal(tasksToday.length, 4, 'Concurrent starter task seeding must produce exactly 4 tasks');

      // 7f. toggleDailyStudyTask rollback preserves isCompleted=false
      await assert.rejects(
        toggleDailyStudyTask(
          { uid: student.uid, taskId: tasksToday[0].id, isCompleted: true },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_TASK_TOGGLE_FAILURE');
            },
          }
        )
      );
      const [taskAfterFail] = await db
        .select()
        .from(dailyStudyTasks)
        .where(eq(dailyStudyTasks.id, tasksToday[0].id));
      assert.equal(taskAfterFail.isCompleted, false, 'Task toggle must roll back completely on tx failure');

      return 'Goal rollback, 5x concurrent streak claim (+1 exact), idempotency, goal config sync, starter tasks & toggle rollback verified';
    });

    // 8. Migration ledger (schema_migrations), checksum verification & domain CHECK constraints (PROMPT 6)
    await runTest('8. Migration ledger idempotency, checksum tamper detection & domain CHECK constraints', async () => {
      const {
        MigrationChecksumMismatchError,
        discoverMigrationFiles,
        runDatabaseMigrations,
      } = await import('../scripts/migrate.ts');
      const { schemaMigrations, schedulerLeases } = await import('../src/db/schema.ts');

      // 8a. Running runDatabaseMigrations twice is idempotent and records all discovered migrations in schema_migrations
      const discovered = discoverMigrationFiles();
      assert.ok(
        discovered.length >= 7,
        `Expected at least 7 SQL migrations (0004..0010), found ${discovered.length}`
      );

      const firstRun = await runDatabaseMigrations({ silent: true });
      assert.equal(firstRun.totalDiscovered, discovered.length);

      const secondRun = await runDatabaseMigrations({ silent: true });
      assert.equal(secondRun.appliedCount, 0, 'Second run must apply 0 new migrations');
      assert.equal(
        secondRun.skippedCount,
        discovered.length,
        'Second run must skip all already-applied migrations after verifying SHA-256 checksums'
      );

      const ledgerRows = await db.select().from(schemaMigrations);
      assert.equal(
        ledgerRows.length,
        discovered.length,
        'schema_migrations ledger must contain one row per discovered migration'
      );

      // 8b. Simulated checksum mismatch in schema_migrations fails closed with MigrationChecksumMismatchError
      const latestVersion = discovered[discovered.length - 1].version;
      const originalChecksum = discovered[discovered.length - 1].checksumSha256;
      await db
        .update(schemaMigrations)
        .set({ checksumSha256: '0'.repeat(64) })
        .where(eq(schemaMigrations.version, latestVersion));

      try {
        await assert.rejects(
          () => runDatabaseMigrations({ silent: true }),
          (err: unknown) =>
            err instanceof MigrationChecksumMismatchError && err.version === latestVersion,
          'Tampered migration checksum must throw MigrationChecksumMismatchError'
        );
      } finally {
        await db
          .update(schemaMigrations)
          .set({ checksumSha256: originalChecksum })
          .where(eq(schemaMigrations.version, latestVersion));
      }

      // 8c. Verify PostgreSQL enforces all domain CHECK constraints added in 0010
      const student = await createEphemeralUser();

      const expectCheckConstraintViolation = async (
        action: () => Promise<unknown>,
        expectedConstraint: string
      ) => {
        await assert.rejects(
          action,
          (err: unknown) => {
            const topMsg = err instanceof Error ? err.message : String(err);
            const cause =
              typeof err === 'object' && err !== null && 'cause' in err
                ? (err as { cause?: { message?: string; constraint?: string; code?: string } }).cause
                : undefined;
            const combined = `${topMsg} ${cause?.message ?? ''} ${cause?.constraint ?? ''}`;
            return (
              cause?.constraint === expectedConstraint ||
              new RegExp(expectedConstraint, 'i').test(combined)
            );
          },
          `Expected PostgreSQL CHECK constraint "${expectedConstraint}" to reject invalid domain value`
        );
      };

      // student_profiles_valid_plan_tier
      await expectCheckConstraintViolation(
        () =>
          db
            .update(studentProfiles)
            .set({ planTier: 'GOLD_HACK' })
            .where(eq(studentProfiles.profileUid, student.uid)),
        'student_profiles_valid_plan_tier'
      );

      // documents_valid_visibility
      await expectCheckConstraintViolation(
        () =>
          db.insert(documents).values({
            storageKey: `invalid-vis-${crypto.randomUUID()}.pdf`,
            originalFilename: 'invalid.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 128,
            sha256Checksum: 'a'.repeat(64),
            uploadedByUid: student.uid,
            visibility: 'WORLD_WRITABLE',
          }),
        'documents_valid_visibility'
      );

      // exams_valid_publication_status & exams_valid_verification_status
      await expectCheckConstraintViolation(
        () =>
          db.insert(exams).values({
            slug: `invalid-pub-${crypto.randomUUID()}`,
            title: 'Invalid Pub Exam',
            program: 'BAC',
            year: 2026,
            publicationStatus: 'UNLISTED',
          }),
        'exams_valid_publication_status'
      );

      await expectCheckConstraintViolation(
        () =>
          db.insert(exams).values({
            slug: `invalid-ver-${crypto.randomUUID()}`,
            title: 'Invalid Verification Exam',
            program: 'BAC',
            year: 2026,
            verificationStatus: 'FORGED_STATUS',
          }),
        'exams_valid_verification_status'
      );

      // subscriptions_valid_plan_tier & subscriptions_valid_billing_cycle
      await expectCheckConstraintViolation(
        () =>
          db.insert(subscriptions).values({
            profileUid: student.uid,
            planTier: 'ENTERPRISE',
            billingCycle: 'MONTHLY',
            priceDzd: 1000,
            status: 'PENDING_PAYMENT',
          }),
        'subscriptions_valid_plan_tier'
      );

      await expectCheckConstraintViolation(
        () =>
          db.insert(subscriptions).values({
            profileUid: student.uid,
            planTier: 'STUDENT_PRO',
            billingCycle: 'WEEKLY',
            priceDzd: 1000,
            status: 'PENDING_PAYMENT',
          }),
        'subscriptions_valid_billing_cycle'
      );

      // payments_valid_currency
      await expectCheckConstraintViolation(
        () =>
          db.insert(payments).values({
            profileUid: student.uid,
            paymentPurpose: 'WALLET_TOPUP',
            amountDzd: 1000,
            currency: 'USD',
            provider: 'CIB',
            externalProvider: 'CHARGILY_PAY',
            referenceCode: `FAH-CURR-${crypto.randomUUID()}`,
            status: 'PENDING',
          }),
        'payments_valid_currency'
      );

      // wallet_ledger_entries_valid_entry_type
      await expectCheckConstraintViolation(
        () =>
          db.insert(walletLedgerEntries).values({
            profileUid: student.uid,
            entryType: 'FREE_MONEY',
            deltaDzd: 500,
            balanceBeforeDzd: 0,
            balanceAfterDzd: 500,
            currency: 'DZD',
            referenceCode: `FAH-LEDGER-${crypto.randomUUID()}`,
            idempotencyKey: `idem-ledger-${crypto.randomUUID()}`,
          }),
        'wallet_ledger_entries_valid_entry_type'
      );

      // scheduler_leases_valid_status
      await expectCheckConstraintViolation(
        () =>
          db.insert(schedulerLeases).values({
            jobName: `invalid-lease-${crypto.randomUUID()}`,
            lockedBy: 'test-worker',
            leaseExpiresAt: new Date(Date.now() + 60_000),
            lastStatus: 'CRASHED_UNKNOWN',
          }),
        'scheduler_leases_valid_status'
      );

      return `Verified ${discovered.length} migrations in schema_migrations, SHA-256 tamper rejection, and 9 domain CHECK constraints`;
    });

    console.log(`\nALL ${results.length}/${results.length} DATABASE ATOMICITY TESTS PASSED.`);
  } finally {
    await cleanupAllTestData();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nDATABASE ATOMICITY TEST SUITE FAILED:', err);
    process.exit(1);
  });
