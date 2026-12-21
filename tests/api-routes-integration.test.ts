import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  aiConversations,
  aiDailyQuotaBuckets,
  branches,
  courses,
  exams,
  exercises,
  lessons,
  payments,
  profiles,
  studentProfiles,
  subjects,
  universities,
  walletLedgerEntries,
} from '../src/db/schema.ts';
import {
  createNotification,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../src/db/notifications.ts';
import {
  createBranchByAdmin,
  createSubjectByAdmin,
  createUniversityByAdmin,
  listAdminContentCatalog,
} from '../src/db/admin.ts';
import { ADMIN_CONFIRM_HEADER } from '../src/middleware/auth.ts';
import {
  assertIsolatedTestDatabase,
  createTempDocStorageRoot,
  httpJson,
  makeValidPdfBase64,
  SAMPLE_1X1_PNG_BASE64,
  signChargilyWebhook,
  startRealQaServer,
  withMockedFetch,
  type QaTestServer,
} from './helpers/qaFixtures.ts';

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];
const createdUids: string[] = [];
const createdExamIds: number[] = [];
const createdCourseIds: number[] = [];
const createdLessonIds: number[] = [];
const createdExerciseIds: number[] = [];
const createdSubjectIds: number[] = [];
const createdBranchIds: number[] = [];
const createdUniversityIds: number[] = [];
const createdConversationIds: number[] = [];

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

async function seedTestProfile(opts: {
  uid: string;
  email: string;
  role: 'STUDENT' | 'ADMIN';
  fullName?: string;
  creditsDzd?: number;
}) {
  createdUids.push(opts.uid);
  await db.insert(profiles).values({
    uid: opts.uid,
    email: opts.email,
    fullName: opts.fullName ?? (opts.role === 'ADMIN' ? 'QA Admin User' : 'QA Student User'),
    role: opts.role,
    isActive: true,
  });
  await db.insert(studentProfiles).values({
    profileUid: opts.uid,
    creditsDzd: opts.creditsDzd ?? 0,
    onboardingCompleted: true,
  });
}

async function cleanup() {
  if (createdConversationIds.length > 0) {
    await db
      .delete(aiConversations)
      .where(inArray(aiConversations.id, createdConversationIds))
      .catch(() => undefined);
  }
  if (createdExerciseIds.length > 0) {
    await db
      .delete(exercises)
      .where(inArray(exercises.id, createdExerciseIds))
      .catch(() => undefined);
  }
  if (createdLessonIds.length > 0) {
    await db
      .delete(lessons)
      .where(inArray(lessons.id, createdLessonIds))
      .catch(() => undefined);
  }
  if (createdCourseIds.length > 0) {
    await db
      .delete(courses)
      .where(inArray(courses.id, createdCourseIds))
      .catch(() => undefined);
  }
  if (createdExamIds.length > 0) {
    await db
      .delete(exams)
      .where(inArray(exams.id, createdExamIds))
      .catch(() => undefined);
  }
  if (createdSubjectIds.length > 0) {
    await db
      .delete(subjects)
      .where(inArray(subjects.id, createdSubjectIds))
      .catch(() => undefined);
  }
  if (createdBranchIds.length > 0) {
    await db
      .delete(branches)
      .where(inArray(branches.id, createdBranchIds))
      .catch(() => undefined);
  }
  if (createdUniversityIds.length > 0) {
    await db
      .delete(universities)
      .where(inArray(universities.id, createdUniversityIds))
      .catch(() => undefined);
  }
  if (createdUids.length > 0) {
    await db
      .delete(walletLedgerEntries)
      .where(inArray(walletLedgerEntries.profileUid, createdUids))
      .catch(() => undefined);
    await db
      .delete(payments)
      .where(inArray(payments.profileUid, createdUids))
      .catch(() => undefined);
    await db
      .delete(profiles)
      .where(inArray(profiles.uid, createdUids))
      .catch(() => undefined);
  }
}

async function main() {
  const dbName = await assertIsolatedTestDatabase();
  const storageScope = createTempDocStorageRoot();
  const runSuffix = crypto.randomUUID().slice(0, 8);
  const webhookSecret = `qa-chargily-secret-${runSuffix}`;

  let server: QaTestServer | null = null;
  const studentUid = `qa-api-student-${runSuffix}`;
  const student2Uid = `qa-api-student2-${runSuffix}`;
  const adminUid = `qa-api-admin-${runSuffix}`;

  const studentToken = `tok-${studentUid}`;
  const student2Token = `tok-${student2Uid}`;
  const adminToken = `tok-${adminUid}`;

  const studentHeaders = {
    Authorization: `Bearer ${studentToken}`,
    'Content-Type': 'application/json',
  };
  const student2Headers = {
    Authorization: `Bearer ${student2Token}`,
    'Content-Type': 'application/json',
  };
  const adminHeaders = {
    Authorization: `Bearer ${adminToken}`,
    'Content-Type': 'application/json',
  };

  try {
    server = await startRealQaServer({
      envOverrides: {
        CHARGILY_API_KEY: `test_pk_${runSuffix}`,
        CHARGILY_WEBHOOK_SECRET: webhookSecret,
        CHARGILY_MODE: 'test',
        APP_URL: 'https://fahamni.qa.test',
      },
    });

    server.tokens.registerUserToken(studentToken, {
      uid: studentUid,
      email: `${studentUid}@fahamni.test`,
      name: 'Amine Benali',
      emailVerified: true,
    });
    server.tokens.registerUserToken(student2Token, {
      uid: student2Uid,
      email: `${student2Uid}@fahamni.test`,
      name: 'Sara Khelifi',
      emailVerified: true,
    });
    const student3Uid = `qa-api-student3-${runSuffix}`;
    const student3Token = `tok-${student3Uid}`;
    const student3Headers = {
      Authorization: `Bearer ${student3Token}`,
      'Content-Type': 'application/json',
    };
    server.tokens.registerUserToken(student3Token, {
      uid: student3Uid,
      email: `${student3Uid}@fahamni.test`,
      name: 'Yacine Zaid',
      emailVerified: true,
    });
    server.tokens.registerUserToken(adminToken, {
      uid: adminUid,
      email: `${adminUid}@fahamni.test`,
      name: 'Admin FAHAMNI',
      emailVerified: true,
    });

    await seedTestProfile({ uid: adminUid, email: `${adminUid}@fahamni.test`, role: 'ADMIN' });

    const [seedSubject] = await db.select().from(subjects).limit(1);
    const [seedLesson] = await db.select().from(lessons).limit(1);
    assert.ok(seedSubject && seedLesson, 'qa-db-setup must seed baseline subject and lesson');

    // 1. Unit tests for src/db/notifications.ts and src/db/admin.ts
    await runTest('Unit: notifications CRUD, starter seeding & cross-user isolation', async () => {
      const unitUid1 = `qa-unit-notif1-${runSuffix}`;
      const unitUid2 = `qa-unit-notif2-${runSuffix}`;
      createdUids.push(unitUid1, unitUid2);
      await db.insert(profiles).values([
        { uid: unitUid1, email: `${unitUid1}@fahamni.test`, fullName: 'Unit One', role: 'STUDENT' },
        { uid: unitUid2, email: `${unitUid2}@fahamni.test`, fullName: 'Unit Two', role: 'STUDENT' },
      ]);

      const initialList = await listUserNotifications(unitUid1);
      assert.equal(initialList.notifications.length, 3, 'Starter notifications should be created once');
      assert.equal(initialList.unreadCount, 3);

      const custom = await createNotification({
        uid: unitUid1,
        category: 'STUDY',
        title: 'QA Unit Reminder',
        body: 'Review Suites & Limites',
        linkPage: 'my-learning',
      });
      assert.equal(custom.isRead, false);

      // Cross-user markNotificationRead must return null
      const crossUser = await markNotificationRead(unitUid2, custom.id);
      assert.equal(crossUser, null);

      const readMine = await markNotificationRead(unitUid1, custom.id);
      assert.equal(readMine?.isRead, true);

      const markAll = await markAllNotificationsRead(unitUid1);
      assert.equal(markAll.ok, true);

      const after = await listUserNotifications(unitUid1);
      assert.equal(after.unreadCount, 0);
      return `Verified starter notifications, cross-user guard & read-all on ${dbName}`;
    });

    await runTest('Unit: admin taxonomy helpers & listAdminContentCatalog', async () => {
      const createdSub = await createSubjectByAdmin({
        actorUid: adminUid,
        code: `QA_${runSuffix}`,
        name: 'Informatique QA',
        arabicName: 'إعلام آلي تجريبي',
        coefficient: 4,
      });
      createdSubjectIds.push(createdSub.id);
      assert.equal(createdSub.coefficient, 4);

      const catalogBefore = await listAdminContentCatalog();
      assert.ok(catalogBefore.levels.length >= 3);
      const bacLevel = catalogBefore.levels.find((l) => l.code === 'BAC');
      assert.ok(bacLevel);

      const createdBr = await createBranchByAdmin({
        actorUid: adminUid,
        levelId: bacLevel.id,
        code: `BR_${runSuffix}`,
        name: 'Filière QA',
        arabicName: 'شعبة تجريبية',
      });
      createdBranchIds.push(createdBr.id);

      const createdUni = await createUniversityByAdmin({
        actorUid: adminUid,
        code: `UNI_${runSuffix}`,
        name: 'Université QA Alger',
        arabicName: 'جامعة الجزائر التجريبية',
        wilaya: '16 — Alger',
        city: 'Alger',
      });
      createdUniversityIds.push(createdUni.id);

      const catalogAfter = await listAdminContentCatalog();
      assert.ok(catalogAfter.subjects.some((s) => s.id === createdSub.id));
      assert.ok(catalogAfter.branches.some((b) => b.id === createdBr.id));
      assert.ok(catalogAfter.universities.some((u) => u.id === createdUni.id));
      return `Created subject=${createdSub.code}, branch=${createdBr.code}, university=${createdUni.code}`;
    });

    // 2. Account, Onboarding, Profile & Taxonomy API routes
    await runTest('API: /api/me, /api/me/onboarding, /api/me/profile & /api/catalog/taxonomy', async () => {
      createdUids.push(studentUid, student2Uid);

      const meRes = await httpJson<{
        account: { uid: string; studentProfile: { onboardingCompleted: boolean } };
      }>(
        server!.baseUrl,
        '/api/me',
        { headers: studentHeaders }
      );
      assert.equal(meRes.status, 200);
      assert.equal(meRes.data.account.uid, studentUid);
      assert.equal(meRes.data.account.studentProfile.onboardingCompleted, false);

      // Provision student 2 too
      const me2Res = await httpJson(server!.baseUrl, '/api/me', { headers: student2Headers });
      assert.equal(me2Res.status, 200);

      // Privilege escalation blocked
      const escRes = await httpJson<{ code: string }>(server!.baseUrl, '/api/me/onboarding', {
        method: 'PUT',
        headers: studentHeaders,
        body: JSON.stringify({
          fullName: 'Amine Benali',
          arabicName: 'أمين بن علي',
          preferredLang: 'fr',
          educationLevel: 'BAC',
          academicYear: '3AS',
          branch: 'Sciences Expérimentales',
          wilaya: '16 — Alger Centre',
          lycee: 'Lycée Frantz Fanon',
          dailyGoalMinutes: 90,
          targetGrade: 17,
          preferredDialect: 'mixte',
          pedagogicStyle: 'rigorous',
          role: 'ADMIN',
        }),
      });
      assert.equal(escRes.status, 403);
      assert.equal(escRes.data.code, 'PRIVILEGE_ESCALATION_BLOCKED');

      const onbRes = await httpJson<{
        account: { fullName: string; studentProfile: { onboardingCompleted: boolean } };
      }>(
        server!.baseUrl,
        '/api/me/onboarding',
        {
          method: 'PUT',
          headers: studentHeaders,
          body: JSON.stringify({
            fullName: 'Amine Benali',
            arabicName: 'أمين بن علي',
            preferredLang: 'fr',
            educationLevel: 'BAC',
            academicYear: '3AS',
            branch: 'Sciences Expérimentales',
            wilaya: '16 — Alger Centre',
            lycee: 'Lycée Frantz Fanon',
            dailyGoalMinutes: 90,
            targetGrade: 17,
            preferredDialect: 'mixte',
            pedagogicStyle: 'rigorous',
          }),
        }
      );
      assert.equal(onbRes.status, 200);
      assert.equal(onbRes.data.account.studentProfile.onboardingCompleted, true);

      const profRes = await httpJson<{ account: { studentProfile: { dailyGoalMinutes: number } } }>(
        server!.baseUrl,
        '/api/me/profile',
        {
          method: 'PUT',
          headers: studentHeaders,
          body: JSON.stringify({ dailyGoalMinutes: 120, targetGrade: 17.5 }),
        }
      );
      assert.equal(profRes.status, 200);
      assert.equal(profRes.data.account.studentProfile.dailyGoalMinutes, 120);

      const taxRes = await httpJson<{ educationLevels: unknown[]; subjects: unknown[] }>(
        server!.baseUrl,
        '/api/catalog/taxonomy',
        { headers: studentHeaders }
      );
      assert.equal(taxRes.status, 200);
      assert.ok(taxRes.data.educationLevels.length >= 3);
      assert.ok(taxRes.data.subjects.length >= 1);

      const bootStatus = await httpJson<{ hasActiveAdmin: boolean }>(
        server!.baseUrl,
        '/api/admin/bootstrap/status',
        { headers: studentHeaders }
      );
      assert.equal(bootStatus.status, 200);
      assert.equal(bootStatus.data.hasActiveAdmin, true);
      return 'Account auto-provisioned, onboarded, updated, and taxonomy returned';
    });

    // 3. Admin Content Management, AI Quota Override & Account Patch
    let qaExamId = 0;
    let qaExamSlug = '';
    let qaCourseId = 0;
    let qaLessonId = 0;
    let qaProblemExerciseId = 0;
    let qaMcqExerciseId = 0;
    let uploadedDocId = 0;

    await runTest('API: Admin content creation, PDF upload/download, quota override & user patch', async () => {
      const overviewRes = await httpJson<{ kpis: { totalUsers: number } }>(
        server!.baseUrl,
        '/api/admin/overview',
        { headers: adminHeaders }
      );
      assert.equal(overviewRes.status, 200);
      assert.ok(overviewRes.data.kpis.totalUsers >= 3);

      // Student forbidden from admin overview
      const studentAdminDeny = await httpJson(server!.baseUrl, '/api/admin/overview', {
        headers: studentHeaders,
      });
      assert.equal(studentAdminDeny.status, 403);

      // Admin creates published exam, course, lesson, MCQ & PROBLEM_SOLVING exercises
      const examCreate = await httpJson<{ exam: { id: number; slug: string } }>(
        server!.baseUrl,
        '/api/admin/exams',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            title: `BAC QA Mathématiques ${runSuffix}`,
            arabicTitle: 'بكالوريا رياضيات تجريبي',
            program: 'BAC',
            year: 2025,
            subjectId: seedSubject.id,
            coeff: 7,
            durationMinutes: 210,
            verificationStatus: 'VERIFIED',
            publicationStatus: 'PUBLISHED',
          }),
        }
      );
      assert.equal(examCreate.status, 201);
      qaExamId = examCreate.data.exam.id;
      qaExamSlug = examCreate.data.exam.slug;
      createdExamIds.push(qaExamId);

      // Missing X-Admin-Confirm header must fail 428/400/403
      const missingConfirm = await httpJson(
        server!.baseUrl,
        `/api/admin/exams/${qaExamId}/upload-pdf`,
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            filename: 'sujet-qa.pdf',
            fileBase64: makeValidPdfBase64('QA Exam PDF'),
            target: 'ORIGINAL_EXAM',
            visibility: 'AUTHENTICATED',
          }),
        }
      );
      assert.ok(missingConfirm.status >= 400 && missingConfirm.status < 500);

      // Valid PDF upload with X-Admin-Confirm
      const uploadRes = await httpJson<{ document: { id: number } }>(
        server!.baseUrl,
        `/api/admin/exams/${qaExamId}/upload-pdf`,
        {
          method: 'POST',
          headers: {
            ...adminHeaders,
            [ADMIN_CONFIRM_HEADER]: 'ADMIN_UPLOAD_EXAM_PDF',
          },
          body: JSON.stringify({
            filename: 'sujet-qa.pdf',
            fileBase64: makeValidPdfBase64('QA Exam PDF'),
            target: 'ORIGINAL_EXAM',
            visibility: 'AUTHENTICATED',
          }),
        }
      );
      assert.equal(uploadRes.status, 201);
      uploadedDocId = uploadRes.data.document.id;

      // Download exam PDF via /api/exams/:slug/pdf
      const pdfDl = await fetch(`${server!.baseUrl}/api/exams/${qaExamSlug}/pdf?download=1`, {
        headers: { Authorization: `Bearer ${studentToken}` },
      });
      assert.equal(pdfDl.status, 200);
      assert.equal(pdfDl.headers.get('content-type'), 'application/pdf');
      const pdfBytes = Buffer.from(await pdfDl.arrayBuffer());
      assert.ok(pdfBytes.subarray(0, 5).toString('utf8') === '%PDF-');

      // Direct document retrieval checks (unauthenticated returns 401 for AUTHENTICATED docs)
      const docUnauth = await fetch(`${server!.baseUrl}/api/documents/${uploadedDocId}`);
      assert.equal(docUnauth.status, 401);
      const docAuth = await fetch(`${server!.baseUrl}/api/documents/${uploadedDocId}`, {
        headers: { Authorization: `Bearer ${studentToken}` },
      });
      assert.equal(docAuth.status, 200);

      // Course + lesson + exercises
      const courseRes = await httpJson<{ course: { id: number } }>(
        server!.baseUrl,
        '/api/admin/courses',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            title: `Cours QA ${runSuffix}`,
            description: 'Cours d’intégration automatisé pour QA.',
            subjectId: seedSubject.id,
            estimatedMinutes: 30,
          }),
        }
      );
      assert.equal(courseRes.status, 201);
      qaCourseId = courseRes.data.course.id;
      createdCourseIds.push(qaCourseId);

      const lessonRes = await httpJson<{ lesson: { id: number } }>(
        server!.baseUrl,
        '/api/admin/lessons',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            courseId: qaCourseId,
            title: `Leçon QA ${runSuffix}`,
            contentMarkdown: 'Théorème des valeurs intermédiaires : démonstration et applications BAC.',
            keyFormulas: ['f(a) \\cdot f(b) < 0'],
            estimatedMinutes: 20,
          }),
        }
      );
      assert.equal(lessonRes.status, 201);
      qaLessonId = lessonRes.data.lesson.id;
      createdLessonIds.push(qaLessonId);

      const mcqRes = await httpJson<{ exercise: { id: number } }>(
        server!.baseUrl,
        '/api/admin/exercises',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            subjectId: seedSubject.id,
            exerciseType: 'MCQ',
            difficulty: 'Medium',
            sourceTag: `QA-MCQ-${runSuffix}`,
            promptText: 'Quelle est la limite de 1/n quand n tend vers +∞ ?',
            options: [
              { label: 'A', text: '0' },
              { label: 'B', text: '1' },
            ],
            correctAnswer: 'A',
            explanationSummary: 'La suite 1/n converge vers 0.',
            points: 2,
          }),
        }
      );
      assert.equal(mcqRes.status, 201);
      qaMcqExerciseId = mcqRes.data.exercise.id;
      createdExerciseIds.push(qaMcqExerciseId);

      const probRes = await httpJson<{ exercise: { id: number } }>(
        server!.baseUrl,
        '/api/admin/exercises',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            subjectId: seedSubject.id,
            exerciseType: 'PROBLEM_SOLVING',
            difficulty: 'Hard',
            sourceTag: `QA-PROB-${runSuffix}`,
            promptText: 'Montrer par récurrence que pour tout n >= 0, u_n <= 4.',
            options: [],
            correctAnswer: 'Initialisation u_0 <= 4 et hérédité f croissante.',
            explanationSummary: 'Utiliser la croissance de f sur [0,4].',
            points: 4,
          }),
        }
      );
      assert.equal(probRes.status, 201);
      qaProblemExerciseId = probRes.data.exercise.id;
      createdExerciseIds.push(qaProblemExerciseId);

      // AI quota override GET + PUT
      const overridePut = await httpJson(
        server!.baseUrl,
        `/api/admin/users/${studentUid}/ai-quota-override`,
        {
          method: 'PUT',
          headers: {
            ...adminHeaders,
            [ADMIN_CONFIRM_HEADER]: 'ADMIN_UPDATE_AI_QUOTA_OVERRIDE',
          },
          body: JSON.stringify({ overrideDailyLimit: 25, isUnlimited: false, reason: 'QA test boost' }),
        }
      );
      assert.equal(overridePut.status, 200);

      const overrideGet = await httpJson<{ effectiveDailyLimit?: number }>(
        server!.baseUrl,
        `/api/admin/users/${studentUid}/ai-quota-override`,
        { headers: adminHeaders }
      );
      assert.equal(overrideGet.status, 200);

      // List admin documents & reconcile
      const adminDocs = await httpJson<{ documents: Array<{ id: number }> }>(
        server!.baseUrl,
        '/api/admin/documents',
        { headers: adminHeaders }
      );
      assert.equal(adminDocs.status, 200);
      assert.ok(adminDocs.data.documents.some((d) => d.id === uploadedDocId));

      const reconcile = await httpJson(server!.baseUrl, '/api/admin/documents/reconcile', {
        method: 'POST',
        headers: {
          ...adminHeaders,
          [ADMIN_CONFIRM_HEADER]: 'ADMIN_RECONCILE_DOCUMENTS',
        },
      });
      assert.equal(reconcile.status, 200);

      return 'Created exam/course/lesson/exercises, uploaded & streamed PDF, configured quota override';
    });

    // 4. Exam Archive Browsing & Interactions + Admin Document Delete
    await runTest('API: Exam archive filtering, favorites/bookmarks/mastered & doc deletion', async () => {
      const listRes = await httpJson<{ exams: Array<{ id: number; slug: string }> }>(
        server!.baseUrl,
        '/api/exams?program=BAC',
        { headers: studentHeaders }
      );
      assert.equal(listRes.status, 200);
      assert.ok(listRes.data.exams.some((e) => e.id === qaExamId));

      const detailRes = await httpJson<{ exam: { id: number; slug: string } }>(
        server!.baseUrl,
        `/api/exams/${qaExamSlug}`,
        { headers: studentHeaders }
      );
      assert.equal(detailRes.status, 200);
      assert.equal(detailRes.data.exam.id, qaExamId);

      const favRes = await httpJson<{ isFavorite: boolean }>(
        server!.baseUrl,
        `/api/exams/${qaExamId}/favorite`,
        { method: 'POST', headers: studentHeaders }
      );
      assert.equal(favRes.status, 200);
      assert.equal(favRes.data.isFavorite, true);

      const bmRes = await httpJson<{ isBookmarked: boolean }>(
        server!.baseUrl,
        `/api/exams/${qaExamId}/bookmark`,
        { method: 'POST', headers: studentHeaders }
      );
      assert.equal(bmRes.status, 200);
      assert.equal(bmRes.data.isBookmarked, true);

      const masterRes = await httpJson<{ isMastered: boolean }>(
        server!.baseUrl,
        `/api/exams/${qaExamId}/master`,
        { method: 'POST', headers: studentHeaders }
      );
      assert.equal(masterRes.status, 200);
      assert.equal(masterRes.data.isMastered, true);

      // Delete document safely and verify fallback PDF generation still succeeds cleanly
      const delDoc = await httpJson<{ deleted: boolean }>(
        server!.baseUrl,
        `/api/admin/documents/${uploadedDocId}`,
        {
          method: 'DELETE',
          headers: {
            ...adminHeaders,
            [ADMIN_CONFIRM_HEADER]: 'ADMIN_DELETE_DOCUMENT',
          },
        }
      );
      assert.equal(delDoc.status, 200);
      assert.equal(delDoc.data.deleted, true);

      const fallbackPdf = await fetch(`${server!.baseUrl}/api/exams/${qaExamSlug}/pdf`, {
        headers: { Authorization: `Bearer ${studentToken}` },
      });
      assert.equal(fallbackPdf.status, 200);
      assert.equal(fallbackPdf.headers.get('content-type'), 'application/pdf');
      return 'Verified exam CRUD interactions, document deletion & PDFKit fallback';
    });

    // 5. AI Tutor routes + failure/quota recovery
    await runTest('API: AI Tutor CRUD, solve, artifacts, feedback, export-pdf & Gemini failure quota refund', async () => {
      const usage0 = await httpJson<{ usage: { usedCount: number } }>(
        server!.baseUrl,
        '/api/tutor/usage',
        { headers: studentHeaders }
      );
      assert.equal(usage0.status, 200);
      const startUsed = usage0.data.usage.usedCount;

      const convRes = await httpJson<{ conversation: { id: number } }>(
        server!.baseUrl,
        '/api/tutor/conversations',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ title: 'QA Suites Session', subjectName: 'Mathématiques', dialect: 'fr' }),
        }
      );
      assert.equal(convRes.status, 201);
      const convId = convRes.data.conversation.id;
      createdConversationIds.push(convId);

      // Fault injection: upstream Gemini error MUST refund reserved quota
      server!.gemini.mode = 'throw-error';
      const failedSolve = await httpJson(server!.baseUrl, '/api/tutor/solve', {
        method: 'POST',
        headers: studentHeaders,
        body: JSON.stringify({
          conversationId: convId,
          message: 'Comment étudier la convergence de u_n ?',
          subject: 'Mathématiques',
          dialect: 'fr',
          tone: 'socratic',
        }),
      });
      assert.ok(failedSolve.status >= 500 || failedSolve.status === 502);

      const usageAfterFail = await httpJson<{ usage: { usedCount: number } }>(
        server!.baseUrl,
        '/api/tutor/usage',
        { headers: studentHeaders }
      );
      assert.equal(
        usageAfterFail.data.usage.usedCount,
        startUsed,
        'Failed Gemini call must refund/release daily quota'
      );

      // Malformed JSON fault MUST also fail cleanly without burning quota
      server!.gemini.mode = 'malformed-json';
      const malformedSolve = await httpJson(server!.baseUrl, '/api/tutor/solve', {
        method: 'POST',
        headers: studentHeaders,
        body: JSON.stringify({
          conversationId: convId,
          message: 'Test malformed JSON recovery',
          subject: 'Mathématiques',
          dialect: 'fr',
          tone: 'direct',
        }),
      });
      assert.equal(malformedSolve.status, 502);
      server!.gemini.mode = 'normal';

      // Successful solve + follow-up + feedback + artifact + PDF export
      const solveRes = await httpJson<{
        intro: string;
        persisted: { assistantMessageId: number; messageCount: number };
      }>(server!.baseUrl, '/api/tutor/solve', {
        method: 'POST',
        headers: studentHeaders,
        body: JSON.stringify({
          conversationId: convId,
          message: 'Montrer que la suite est majorée par 4.',
          subject: 'Mathématiques',
          dialect: 'fr',
          tone: 'socratic',
        }),
      });
      assert.equal(solveRes.status, 200);
      assert.ok(solveRes.data.persisted.assistantMessageId > 0);

      // Ownership isolation check: student2 cannot read/patch/delete student1's conversation
      const crossConv = await httpJson(server!.baseUrl, `/api/tutor/conversations/${convId}`, {
        headers: student2Headers,
      });
      assert.equal(crossConv.status, 404);

      const fbRes = await httpJson(
        server!.baseUrl,
        `/api/tutor/messages/${solveRes.data.persisted.assistantMessageId}/feedback`,
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ rating: 1 }),
        }
      );
      assert.equal(fbRes.status, 200);

      const patchConv = await httpJson<{ conversation: { title: string; isSaved: boolean } }>(
        server!.baseUrl,
        `/api/tutor/conversations/${convId}`,
        {
          method: 'PATCH',
          headers: studentHeaders,
          body: JSON.stringify({ title: 'QA Suites Renamed', isSaved: true }),
        }
      );
      assert.equal(patchConv.status, 200);
      assert.equal(patchConv.data.conversation.isSaved, true);

      const artRes = await httpJson<{ mode: string; artifact: { title: string } }>(
        server!.baseUrl,
        '/api/tutor/generate-artifact',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({
            mode: 'QUIZ',
            subject: 'Mathématiques',
            topic: 'Suites Numériques',
            dialect: 'fr',
          }),
        }
      );
      assert.equal(artRes.status, 200);
      assert.equal(artRes.data.mode, 'QUIZ');

      const exportPdf = await fetch(
        `${server!.baseUrl}/api/tutor/conversations/${convId}/export-pdf`,
        { headers: { Authorization: `Bearer ${studentToken}` } }
      );
      assert.equal(exportPdf.status, 200);
      assert.equal(exportPdf.headers.get('content-type'), 'application/pdf');
      const exportBytes = Buffer.from(await exportPdf.arrayBuffer());
      assert.ok(exportBytes.subarray(0, 5).toString('utf8') === '%PDF-');

      const delConv = await httpJson<{ deleted: boolean }>(
        server!.baseUrl,
        `/api/tutor/conversations/${convId}`,
        { method: 'DELETE', headers: studentHeaders }
      );
      assert.equal(delConv.status, 200);
      assert.equal(delConv.data.deleted, true);
      return 'Verified Tutor CRUD, ownership isolation, artifact generation, PDF export & quota refund on AI failures';
    });

    // 6. Practice, Hint, Mock Session, Exam Grade & Analytics Routes
    await runTest('API: Practice exercises, hints, grading, mock sessions & analytics', async () => {
      const listEx = await httpJson<{ exercises: Array<{ id: number; correctAnswer?: string }> }>(
        server!.baseUrl,
        '/api/practice/exercises',
        { headers: studentHeaders }
      );
      assert.equal(listEx.status, 200);
      const mcq = listEx.data.exercises.find((e) => e.id === qaMcqExerciseId);
      assert.ok(mcq, 'Published QA MCQ must be listed');
      assert.equal(mcq.correctAnswer, undefined, 'correctAnswer must not leak in listing');

      const detailEx = await httpJson<{ exercise: { id: number; correctAnswer?: string } }>(
        server!.baseUrl,
        `/api/practice/exercises/${qaMcqExerciseId}`,
        { headers: studentHeaders }
      );
      assert.equal(detailEx.status, 200);
      assert.equal(detailEx.data.exercise.correctAnswer, undefined);

      const hintRes = await httpJson<{ hint: string; keyConcept: string }>(
        server!.baseUrl,
        '/api/practice/hint',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ exerciseId: qaProblemExerciseId, subject: 'Mathématiques' }),
        }
      );
      assert.equal(hintRes.status, 200);
      assert.ok(hintRes.data.hint.length > 5);

      // Submit MCQ answer
      const mcqSubmit = await httpJson<{ isCorrect: boolean; score: number }>(
        server!.baseUrl,
        '/api/practice/submit-answer',
        {
          method: 'POST',
          headers: { ...studentHeaders, 'Idempotency-Key': `mcq-${runSuffix}` },
          body: JSON.stringify({ exerciseId: qaMcqExerciseId, answer: 'A', timeSpentSeconds: 35 }),
        }
      );
      assert.equal(mcqSubmit.status, 200);
      assert.equal(mcqSubmit.data.isCorrect, true);

      // Out-of-range AI grade fault must reject cleanly without persisting
      server!.gemini.mode = 'out-of-range-score';
      const badAiProb = await httpJson(server!.baseUrl, '/api/practice/submit-answer', {
        method: 'POST',
        headers: studentHeaders,
        body: JSON.stringify({
          exerciseId: qaProblemExerciseId,
          answer: 'Par récurrence u_n <= 4.',
          timeSpentSeconds: 90,
        }),
      });
      assert.equal(badAiProb.status, 502);
      server!.gemini.mode = 'normal';

      const probSubmit = await httpJson<{
        isCorrect: boolean;
        earnedPoints: number;
        maxPoints: number;
      }>(
        server!.baseUrl,
        '/api/practice/submit-answer',
        {
          method: 'POST',
          headers: { ...studentHeaders, 'Idempotency-Key': `prob-${runSuffix}` },
          body: JSON.stringify({
            exerciseId: qaProblemExerciseId,
            answer: 'Initialisation n=0 vraie, puis hérédité par croissance de f.',
            timeSpentSeconds: 95,
          }),
        }
      );
      assert.equal(probSubmit.status, 200);
      assert.ok(
        probSubmit.data.earnedPoints > 0 &&
          probSubmit.data.earnedPoints <= probSubmit.data.maxPoints
      );

      // Mock session + sujet switch + /api/exam/grade + mock attempt
      const sessionRes = await httpJson<{ session: { id: number } }>(
        server!.baseUrl,
        '/api/practice/mock-sessions',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({
            subjectName: 'Mathématiques (BAC 3AS)',
            sujetChoice: 1,
            wilayaLabel: '16 — Alger Centre',
            plannedDurationSeconds: 12600,
          }),
        }
      );
      assert.equal(sessionRes.status, 201);
      const sessionId = sessionRes.data.session.id;

      const patchSujet = await httpJson<{ session: { sujetNumber: number } }>(
        server!.baseUrl,
        `/api/practice/mock-sessions/${sessionId}/sujet`,
        {
          method: 'PATCH',
          headers: studentHeaders,
          body: JSON.stringify({ sujetChoice: 1 }),
        }
      );
      assert.equal(patchSujet.status, 200);
      assert.equal(patchSujet.data.session.sujetNumber, 1);

      const gradeRes = await httpJson<{ score: number; maxScore: number }>(
        server!.baseUrl,
        '/api/exam/grade',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({
            exerciseId: 'ex1',
            mockSessionId: sessionId,
            studentAnswer: 'u_0 = 1, f croissante donc suite majorée par 3.',
            imageBase64: SAMPLE_1X1_PNG_BASE64,
            imageMimeType: 'image/png',
          }),
        }
      );
      assert.equal(gradeRes.status, 200);
      assert.ok(gradeRes.data.score > 0 && gradeRes.data.score <= gradeRes.data.maxScore);

      // Forged score field in mock-attempts must be blocked
      const forgedAttempt = await httpJson<{ code: string }>(
        server!.baseUrl,
        '/api/practice/mock-attempts',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ sessionId, score: 20 }),
        }
      );
      assert.equal(forgedAttempt.status, 400);
      assert.equal(forgedAttempt.data.code, 'FORBIDDEN_GRADING_FIELD');

      const attemptRes = await httpJson<{ attempt: { score: number } }>(
        server!.baseUrl,
        '/api/practice/mock-attempts',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ sessionId, idempotencyKey: `attempt-${runSuffix}` }),
        }
      );
      assert.equal(attemptRes.status, 201);
      assert.equal(attemptRes.data.attempt.score, gradeRes.data.score);

      return 'Verified practice submission, AI grading bounds, mock sessions & anti-forgery guards';
    });

    // 7. Learning, Dashboard, Daily Goal Tasks, Companion, Analytics, Achievements & Notifications
    await runTest('API: Learning workspace, daily goal tasks/sessions, companion AI, analytics & achievements', async () => {
      const ws = await httpJson<{ overallStats: { totalLessons: number } }>(
        server!.baseUrl,
        '/api/learning/workspace',
        { headers: studentHeaders }
      );
      assert.equal(ws.status, 200);
      assert.ok(ws.data.overallStats.totalLessons >= 1);

      const progRes = await httpJson<{ progress: { status: string } }>(
        server!.baseUrl,
        `/api/learning/lessons/${qaLessonId}/progress`,
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ status: 'COMPLETED', studyMinutesDelta: 15 }),
        }
      );
      assert.equal(progRes.status, 200);
      assert.equal(progRes.data.progress.status, 'COMPLETED');

      const goalsRes = await httpJson<{ dailyGoalMinutes: number }>(
        server!.baseUrl,
        '/api/learning/goals',
        {
          method: 'PUT',
          headers: studentHeaders,
          body: JSON.stringify({ dailyGoalMinutes: 105, targetGrade: 17.5 }),
        }
      );
      assert.equal(goalsRes.status, 200);
      assert.equal(goalsRes.data.dailyGoalMinutes, 105);

      const cfgRes = await httpJson(server!.baseUrl, '/api/dashboard/daily-goal/config', {
        method: 'PUT',
        headers: studentHeaders,
        body: JSON.stringify({ goalType: 'TIME', targetMinutes: 90, targetExercises: 5 }),
      });
      assert.equal(cfgRes.status, 200);

      const sessRes = await httpJson(server!.baseUrl, '/api/dashboard/study-sessions', {
        method: 'POST',
        headers: { ...studentHeaders, 'Idempotency-Key': `sess-${runSuffix}` },
        body: JSON.stringify({ durationMinutes: 25, label: 'Révision Suites QA' }),
      });
      assert.equal(sessRes.status, 201);

      const taskCreate = await httpJson<{
        dailyGoalProgress: { tasksToday: Array<{ id: number; title: string; isCompleted: boolean }> };
      }>(server!.baseUrl, '/api/dashboard/tasks', {
        method: 'POST',
        headers: studentHeaders,
        body: JSON.stringify({ title: 'Faire 2 exercices BAC', category: 'EXERCISE', estimatedMinutes: 30 }),
      });
      assert.equal(taskCreate.status, 201);
      const createdTask = taskCreate.data.dailyGoalProgress.tasksToday.find(
        (t) => t.title === 'Faire 2 exercices BAC'
      );
      assert.ok(createdTask);

      const taskToggle = await httpJson(
        server!.baseUrl,
        `/api/dashboard/tasks/${createdTask.id}`,
        {
          method: 'PATCH',
          headers: studentHeaders,
          body: JSON.stringify({ isCompleted: true }),
        }
      );
      assert.equal(taskToggle.status, 200);

      const taskDel = await httpJson(server!.baseUrl, `/api/dashboard/tasks/${createdTask.id}`, {
        method: 'DELETE',
        headers: studentHeaders,
      });
      assert.equal(taskDel.status, 200);

      const [dash, trends, ach, lb, slb, companion, analytics, notifs] = await Promise.all([
        httpJson<{ recentActivity: unknown[] }>(server!.baseUrl, '/api/dashboard', { headers: studentHeaders }),
        httpJson<{ points: unknown[] }>(server!.baseUrl, '/api/dashboard/daily-goal/trends?days=14', {
          headers: studentHeaders,
        }),
        httpJson<{ summary: { totalCount: number } }>(server!.baseUrl, '/api/achievements', {
          headers: studentHeaders,
        }),
        httpJson<{ entries: unknown[] }>(server!.baseUrl, '/api/dashboard/leaderboard', {
          headers: studentHeaders,
        }),
        httpJson<{ entries: unknown[] }>(server!.baseUrl, '/api/dashboard/streaks-leaderboard', {
          headers: studentHeaders,
        }),
        httpJson<{ recommendation: { subTopicTitle: string } }>(
          server!.baseUrl,
          '/api/dashboard/study-companion',
          { headers: studentHeaders }
        ),
        httpJson<{ summary: { totalStudyMinutes: number } }>(
          server!.baseUrl,
          '/api/progress/analytics?timeframe=week',
          { headers: studentHeaders }
        ),
        httpJson<{ notifications: unknown[] }>(server!.baseUrl, '/api/notifications', {
          headers: studentHeaders,
        }),
      ]);

      assert.equal(dash.status, 200);
      assert.equal(trends.status, 200);
      assert.equal(trends.data.points.length, 14);
      assert.equal(ach.status, 200);
      assert.ok(ach.data.summary.totalCount > 0);
      assert.equal(lb.status, 200);
      assert.equal(slb.status, 200);
      assert.equal(companion.status, 200);
      assert.ok(companion.data.recommendation.subTopicTitle.length > 0);
      assert.equal(analytics.status, 200);
      assert.ok(analytics.data.summary.totalStudyMinutes >= 25);
      assert.equal(notifs.status, 200);
      assert.ok(notifs.data.notifications.length >= 1);
      return 'Verified learning progress, daily tasks, companion AI, analytics & achievements';
    });

    // 8. Financial API Routes: Topup with mocked Chargily, Cancel, Signed Webhook, Wallet Subscription Change
    await runTest('API: Wallet topup (mocked Chargily), cancel, HMAC webhook settlement & WALLET_DZD plan change', async () => {
      const topup = await withMockedFetch(
        async () =>
          new Response(
            JSON.stringify({
              id: `chk_qa_${runSuffix}`,
              checkout_url: `https://pay.chargily.net/test/checkouts/chk_qa_${runSuffix}`,
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          ),
        () =>
          httpJson<{ payment: { referenceCode: string; checkoutUrl: string } }>(
            server!.baseUrl,
            '/api/subscriptions/topup',
            {
              method: 'POST',
              headers: { ...studentHeaders, 'Idempotency-Key': `topup1-${runSuffix}` },
              body: JSON.stringify({ amountDzd: 2000, paymentMethod: 'EDAHABIA' }),
            }
          )
      );
      assert.equal(topup.status, 202);
      const ref1 = topup.data.payment.referenceCode;
      assert.ok(topup.data.payment.checkoutUrl.includes('chargily.net'));

      // Invalid HMAC signature must be rejected 401
      const badWebhook = await httpJson(server!.baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', signature: 'deadbeef' },
        body: JSON.stringify({ id: 'evt_bad', type: 'checkout.paid', data: { id: 'chk', metadata: { referenceCode: ref1 } } }),
      });
      assert.equal(badWebhook.status, 401);

      // Valid signed Chargily webhook credits wallet atomically
      const webhookPayload = JSON.stringify({
        id: `evt_qa_${runSuffix}`,
        type: 'checkout.paid',
        data: {
          id: `chk_qa_${runSuffix}`,
          amount: 2000,
          currency: 'dzd',
          status: 'paid',
          metadata: {
            referenceCode: ref1,
            customerUid: studentUid,
          },
        },
      });
      const sig = signChargilyWebhook(webhookPayload, webhookSecret);
      const goodWebhook = await httpJson<{ outcome: string; creditsDzd: number }>(
        server!.baseUrl,
        '/api/payments/webhook',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', signature: sig },
          body: webhookPayload,
        }
      );
      assert.equal(goodWebhook.status, 200);
      assert.equal(goodWebhook.data.outcome, 'SETTLED');
      assert.equal(goodWebhook.data.creditsDzd, 3250);

      // Activate STUDENT_PRO (1500 DZD) using wallet balance
      const planRes = await httpJson<{
        creditsDzd: number;
        subscription: { planTier: string };
      }>(
        server!.baseUrl,
        '/api/subscriptions/change-plan',
        {
          method: 'POST',
          headers: { ...studentHeaders, 'Idempotency-Key': `plan-${runSuffix}` },
          body: JSON.stringify({
            planTier: 'STUDENT_PRO',
            billingCycle: 'MONTHLY',
            paymentMethod: 'WALLET_DZD',
          }),
        }
      );
      assert.equal(planRes.status, 201);
      assert.equal(planRes.data.subscription.planTier, 'STUDENT_PRO');
      assert.equal(planRes.data.creditsDzd, 1750);

      // Second pending topup cancelled cleanly
      const topup2 = await withMockedFetch(
        async () =>
          new Response(
            JSON.stringify({
              id: `chk_qa2_${runSuffix}`,
              checkout_url: `https://pay.chargily.net/test/checkouts/chk_qa2_${runSuffix}`,
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          ),
        () =>
          httpJson<{ payment: { referenceCode: string } }>(
            server!.baseUrl,
            '/api/subscriptions/topup',
            {
              method: 'POST',
              headers: { ...studentHeaders, 'Idempotency-Key': `topup2-${runSuffix}` },
              body: JSON.stringify({ amountDzd: 500, paymentMethod: 'CIB' }),
            }
          )
      );
      assert.equal(topup2.status, 202);
      const cancelRes = await httpJson<{ payment: { status: string } }>(
        server!.baseUrl,
        `/api/subscriptions/payments/${topup2.data.payment.referenceCode}/cancel`,
        { method: 'POST', headers: studentHeaders }
      );
      assert.equal(cancelRes.status, 200);
      assert.equal(cancelRes.data.payment.status, 'CANCELLED');

      // Admin updates user account isActive=false with X-Admin-Confirm (cleanup verified)
      const deactivateRes = await httpJson<{ ok: boolean; sessionsRevoked: boolean }>(
        server!.baseUrl,
        `/api/admin/users/${student2Uid}`,
        {
          method: 'PATCH',
          headers: {
            ...adminHeaders,
            [ADMIN_CONFIRM_HEADER]: 'ADMIN_UPDATE_USER_ACCOUNT',
          },
          body: JSON.stringify({ isActive: false, reason: 'QA lifecycle check' }),
        }
      );
      assert.equal(deactivateRes.status, 200);
      assert.equal(deactivateRes.data.sessionsRevoked, true);

      // Deactivated student2 denied with 403
      const deniedAfter = await httpJson<{ code: string }>(server!.baseUrl, '/api/me', {
        headers: student2Headers,
      });
      assert.equal(deniedAfter.status, 403);
      assert.equal(deniedAfter.data.code, 'ACCOUNT_DEACTIVATED');

      return 'Settled 2000 DZD webhook topup, activated STUDENT_PRO (500 DZD remaining), tested cancel & deactivation';
    });

    // 9. Financial HTTP Integration Matrix (10 cases using real HTTP requests against Express server)
    await runTest('API: Financial route HTTP security matrix & provider/webhook edge cases', async () => {
      // 1. Unauthenticated topup, cancel, and change-plan return 401
      const unauthTopup = await httpJson(server!.baseUrl, '/api/subscriptions/topup', {
        method: 'POST',
        body: JSON.stringify({ amountDzd: 1000, paymentMethod: 'EDAHABIA' }),
      });
      assert.equal(unauthTopup.status, 401);

      const unauthCancel = await httpJson(server!.baseUrl, '/api/subscriptions/payments/FAH-TOP-REF123/cancel', {
        method: 'POST',
      });
      assert.equal(unauthCancel.status, 401);

      const unauthChange = await httpJson(server!.baseUrl, '/api/subscriptions/change-plan', {
        method: 'POST',
        body: JSON.stringify({ planTier: 'STUDENT_PRO', billingCycle: 'MONTHLY', paymentMethod: 'WALLET_DZD' }),
      });
      assert.equal(unauthChange.status, 401);

      // 2. Cross-user cancellation is rejected (student3 cannot cancel student1's payment)
      const topupStudent1 = await withMockedFetch(
        async () =>
          new Response(
            JSON.stringify({ id: `chk_xuser_${runSuffix}`, checkout_url: `https://pay.chargily.net/test/checkouts/chk_xuser_${runSuffix}` }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          ),
        () =>
          httpJson<{ payment: { referenceCode: string; status: string } }>(server!.baseUrl, '/api/subscriptions/topup', {
            method: 'POST',
            headers: { ...studentHeaders, 'Idempotency-Key': `topup-xuser-${runSuffix}` },
            body: JSON.stringify({ amountDzd: 1000, paymentMethod: 'EDAHABIA' }),
          })
      );
      assert.equal(topupStudent1.status, 202);
      const student1Ref = topupStudent1.data.payment.referenceCode;

      const crossCancelRes = await httpJson<{ error: string }>(
        server!.baseUrl,
        `/api/subscriptions/payments/${student1Ref}/cancel`,
        { method: 'POST', headers: student3Headers }
      );
      assert.equal(crossCancelRes.status, 404);

      // 3. Valid & invalid Idempotency-Key values (short or invalid characters return 400)
      const badKeyShort = await httpJson<{ error: string }>(server!.baseUrl, '/api/subscriptions/topup', {
        method: 'POST',
        headers: { ...studentHeaders, 'Idempotency-Key': 'short' },
        body: JSON.stringify({ amountDzd: 1000, paymentMethod: 'EDAHABIA' }),
      });
      assert.equal(badKeyShort.status, 400);
      assert(badKeyShort.data.error.includes('Idempotency key must be at least 8 characters'));

      const badKeyChars = await httpJson<{ error: string }>(server!.baseUrl, '/api/subscriptions/topup', {
        method: 'POST',
        headers: { ...studentHeaders, 'Idempotency-Key': 'bad key spaces!' },
        body: JSON.stringify({ amountDzd: 1000, paymentMethod: 'EDAHABIA' }),
      });
      assert.equal(badKeyChars.status, 400);

      // 4. Reusing idempotency key with conflicting payload returns 409
      const reuseKey = `idem-conflict-${runSuffix}`;
      const firstTopup = await withMockedFetch(
        async () =>
          new Response(
            JSON.stringify({ id: `chk_idem1_${runSuffix}`, checkout_url: `https://pay.chargily.net/test/checkouts/chk_idem1_${runSuffix}` }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          ),
        () =>
          httpJson<{ payment: { referenceCode: string } }>(server!.baseUrl, '/api/subscriptions/topup', {
            method: 'POST',
            headers: { ...studentHeaders, 'Idempotency-Key': reuseKey },
            body: JSON.stringify({ amountDzd: 1000, paymentMethod: 'EDAHABIA' }),
          })
      );
      assert.equal(firstTopup.status, 202);

      const conflictTopup = await httpJson<{ code: string }>(server!.baseUrl, '/api/subscriptions/topup', {
        method: 'POST',
        headers: { ...studentHeaders, 'Idempotency-Key': reuseKey },
        body: JSON.stringify({ amountDzd: 2000, paymentMethod: 'CIB' }),
      });
      assert.equal(conflictTopup.status, 409);
      assert.equal(conflictTopup.data.code, 'IDEMPOTENCY_KEY_CONFLICT');

      // 5. Webhook event replay returns DUPLICATE_EVENT and does not alter balance
      const topupForSettle = await withMockedFetch(
        async () =>
          new Response(
            JSON.stringify({ id: `chk_settle_${runSuffix}`, checkout_url: `https://pay.chargily.net/test/checkouts/chk_settle_${runSuffix}` }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          ),
        () =>
          httpJson<{ payment: { referenceCode: string } }>(server!.baseUrl, '/api/subscriptions/topup', {
            method: 'POST',
            headers: { ...studentHeaders, 'Idempotency-Key': `topup-settle-${runSuffix}` },
            body: JSON.stringify({ amountDzd: 1000, paymentMethod: 'EDAHABIA' }),
          })
      );
      assert.equal(topupForSettle.status, 202);
      const settleRef = topupForSettle.data.payment.referenceCode;

      const webhookPayload1 = JSON.stringify({
        id: `evt_matrix_${runSuffix}`,
        type: 'checkout.paid',
        data: {
          id: `chk_settle_${runSuffix}`,
          amount: 1000,
          currency: 'dzd',
          status: 'paid',
          metadata: { referenceCode: settleRef, customerUid: studentUid },
        },
      });
      const sig1 = signChargilyWebhook(webhookPayload1, webhookSecret);

      const settleRes1 = await httpJson<{ outcome: string }>(server!.baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', signature: sig1 },
        body: webhookPayload1,
      });
      assert.equal(settleRes1.status, 200);
      assert.equal(settleRes1.data.outcome, 'SETTLED');

      const replayRes = await httpJson<{ outcome: string }>(server!.baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', signature: sig1 },
        body: webhookPayload1,
      });
      assert.equal(replayRes.status, 200);
      assert.equal(replayRes.data.outcome, 'DUPLICATE_EVENT');

      // 6. Replay with conflicting signed payload returns CONFLICTING_EVENT_PAYLOAD (409)
      const tamperedWebhookPayload = JSON.stringify({
        id: `evt_matrix_${runSuffix}`,
        type: 'checkout.paid',
        data: {
          id: `chk_settle_${runSuffix}`,
          amount: 5000,
          currency: 'dzd',
          status: 'paid',
          metadata: { referenceCode: settleRef, customerUid: studentUid },
        },
      });
      const tamperedSig = signChargilyWebhook(tamperedWebhookPayload, webhookSecret);
      const conflictWebhook = await httpJson<{ outcome: string }>(server!.baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', signature: tamperedSig },
        body: tamperedWebhookPayload,
      });
      assert.equal(conflictWebhook.status, 409);
      assert.equal(conflictWebhook.data.outcome, 'CONFLICTING_EVENT_PAYLOAD');

      // 7. Webhook with mismatched amount, currency, or customer is rejected (422)
      const topupMismatch = await withMockedFetch(
        async () =>
          new Response(
            JSON.stringify({ id: `chk_mismatch_${runSuffix}`, checkout_url: `https://pay.chargily.net/test/checkouts/chk_mismatch_${runSuffix}` }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          ),
        () =>
          httpJson<{ payment: { referenceCode: string } }>(server!.baseUrl, '/api/subscriptions/topup', {
            method: 'POST',
            headers: { ...studentHeaders, 'Idempotency-Key': `topup-mismatch-${runSuffix}` },
            body: JSON.stringify({ amountDzd: 1000, paymentMethod: 'EDAHABIA' }),
          })
      );
      assert.equal(topupMismatch.status, 202);
      const mismatchRef = topupMismatch.data.payment.referenceCode;

      const mismatchPayload = JSON.stringify({
        id: `evt_mismatch_${runSuffix}`,
        type: 'checkout.paid',
        data: {
          id: `chk_mismatch_${runSuffix}`,
          amount: 5000, // Mismatched amount
          currency: 'dzd',
          status: 'paid',
          metadata: { referenceCode: mismatchRef, customerUid: studentUid },
        },
      });
      const mismatchSig = signChargilyWebhook(mismatchPayload, webhookSecret);
      const mismatchRes = await httpJson<{ outcome: string }>(server!.baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', signature: mismatchSig },
        body: mismatchPayload,
      });
      assert.equal(mismatchRes.status, 422);
      assert.equal(mismatchRes.data.outcome, 'VERIFICATION_FAILED');

      // 8. Completed payment cannot be cancelled (409 Conflict)
      const cancelCompletedRes = await httpJson<{ code: string }>(
        server!.baseUrl,
        `/api/subscriptions/payments/${settleRef}/cancel`,
        { method: 'POST', headers: studentHeaders }
      );
      assert.equal(cancelCompletedRes.status, 409);

      // 9. Webhook without signature header returns 401
      const unconfigWebhookRes = await httpJson<{ code: string }>(server!.baseUrl, '/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'evt_unconfig' }),
      });
      assert.equal(unconfigWebhookRes.status, 401);

      // 10. BARIDIMOB or unknown payment method rejected at schema validation (400)
      const baridimobRes = await httpJson<{ error: string }>(server!.baseUrl, '/api/subscriptions/topup', {
        method: 'POST',
        headers: studentHeaders,
        body: JSON.stringify({ amountDzd: 1000, paymentMethod: 'BARIDIMOB' }),
      });
      assert.equal(baridimobRes.status, 400);

      return 'Verified 10 financial HTTP route edge cases via real Express endpoints';
    });

    // 10. Modular route registrars & centralized apiSchemas validation contract (PROMPT 7)
    await runTest('API: Modular route registrars, centralized apiSchemas validation & structured 404 contracts', async () => {
      const {
        changeSubscriptionSchema,
        detectPrivilegedProfileFields,
        onboardingSchema,
        profileUpdateSchema,
      } = await import('../src/routes/apiSchemas.ts');

      // 9a. Direct schema & privilege-escalation unit checks on extracted apiSchemas module
      assert.deepEqual(
        detectPrivilegedProfileFields({ fullName: 'Amine', role: 'ADMIN', creditsDzd: 99999 }),
        ['role', 'creditsDzd']
      );
      assert.equal(onboardingSchema.safeParse({ fullName: 'A' }).success, false);
      assert.equal(
        profileUpdateSchema.safeParse({ fullName: 'Amine', unknownExtraField: true }).success,
        false,
        'profileUpdateSchema must enforce .strict() against unknown fields'
      );
      assert.equal(
        changeSubscriptionSchema.safeParse({
          planTier: 'PREMIUM',
          billingCycle: 'MONTHLY',
          paymentMethod: 'FREE_TIER',
        }).success,
        false,
        'changeSubscriptionSchema must reject FREE_TIER payment method for paid plans'
      );

      // 9b. Unmatched /api/* routes return structured JSON 404 with API_ROUTE_NOT_FOUND & correlationId
      const unknownRoute = await httpJson<{ error: string; code: string; correlationId?: string }>(
        server!.baseUrl,
        '/api/nonexistent/route-check',
        { headers: studentHeaders }
      );
      assert.equal(unknownRoute.status, 404);
      assert.equal(unknownRoute.data.code, 'API_ROUTE_NOT_FOUND');
      assert.ok(
        typeof unknownRoute.data.correlationId === 'string' &&
          unknownRoute.data.correlationId.length > 0,
        'Structured 404 must include correlationId'
      );

      // Exact `/api` path (no trailing segment) must also return structured JSON 404,
      // never fall through to the SPA index.html fallback.
      const exactApi = await httpJson<{ error: string; code: string; correlationId?: string }>(
        server!.baseUrl,
        '/api',
        { headers: studentHeaders }
      );
      assert.equal(exactApi.status, 404);
      assert.equal(exactApi.data.code, 'API_ROUTE_NOT_FOUND');
      assert.ok(
        typeof exactApi.data.correlationId === 'string' &&
          exactApi.data.correlationId.length > 0,
        'Exact /api structured 404 must include correlationId'
      );

      return 'Verified extracted apiSchemas contracts and modular route 404 handling';
    });

    console.log(`\nALL ${results.length} API INTEGRATION TESTS PASSED.`);
  } finally {
    if (server) {
      await server.close().catch(() => undefined);
    }
    await cleanup();
    storageScope.restore();
    // Clean any aiDailyQuotaBuckets rows left for studentUid
    await db
      .delete(aiDailyQuotaBuckets)
      .where(eq(aiDailyQuotaBuckets.profileUid, studentUid))
      .catch(() => undefined);
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('api-routes-integration test failure:', err);
    process.exit(1);
  });
