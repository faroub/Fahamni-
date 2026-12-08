import 'dotenv/config';
import assert from 'node:assert/strict';
import { eq, inArray, or, like, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  courses,
  exams,
  exercises,
  lessons,
  payments,
  profiles,
  subjects,
  walletLedgerEntries,
} from '../src/db/schema.ts';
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

interface WorkflowStepResult {
  workflow: string;
  passed: boolean;
  details: string;
}

const results: WorkflowStepResult[] = [];

async function runWorkflow(name: string, fn: () => Promise<string>) {
  try {
    const details = await fn();
    results.push({ workflow: name, passed: true, details });
    console.log(`PASS: ${name} — ${details}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ workflow: name, passed: false, details: msg });
    console.error(`FAIL: ${name} — ${msg}`);
    throw err;
  }
}

async function main() {
  const dbName = await assertIsolatedTestDatabase();
  const storageScope = createTempDocStorageRoot();
  const runId = crypto.randomUUID().slice(0, 8);

  const bootstrapAdminEmail = `qa-e2e-admin-${runId}@fahamni.test`;
  const bootstrapToken = `qa-bootstrap-secret-token-${runId}-2026`;
  const webhookSecret = `qa-e2e-chargily-${runId}`;

  const adminUid = `qa-e2e-admin-${runId}`;
  const studentUid = `qa-e2e-student-${runId}`;
  const unverifiedUid = `qa-e2e-unverified-${runId}`;

  const adminBearer = `e2e-tok-${adminUid}`;
  const studentBearer = `e2e-tok-${studentUid}`;
  const unverifiedBearer = `e2e-tok-${unverifiedUid}`;

  const createdUids = [adminUid, studentUid, unverifiedUid];
  const createdExamIds: number[] = [];
  const createdCourseIds: number[] = [];
  const createdLessonIds: number[] = [];
  const createdExerciseIds: number[] = [];

  const prevBootstrapEmail = process.env.ADMIN_BOOTSTRAP_EMAIL;
  const prevBootstrapToken = process.env.ADMIN_BOOTSTRAP_TOKEN;

  // Clean up any leftover synthetic QA admin profiles so genuine fresh bootstrap 200 can be verified cleanly
  await db
    .delete(profiles)
    .where(or(like(profiles.email, '%.test'), like(profiles.email, '%.local'), like(profiles.uid, 'qa-%'), eq(profiles.role, 'ADMIN')))
    .catch(() => undefined);

  process.env.ADMIN_BOOTSTRAP_EMAIL = bootstrapAdminEmail;
  process.env.ADMIN_BOOTSTRAP_TOKEN = bootstrapToken;

  let server: QaTestServer | null = null;

  try {
    server = await startRealQaServer({
      envOverrides: {
        ADMIN_BOOTSTRAP_EMAIL: bootstrapAdminEmail,
        ADMIN_BOOTSTRAP_TOKEN: bootstrapToken,
        CHARGILY_API_KEY: `test_pk_e2e_${runId}`,
        CHARGILY_WEBHOOK_SECRET: webhookSecret,
        CHARGILY_MODE: 'test',
        APP_URL: 'https://fahamni.qa.test',
      },
    });

    server.tokens.registerUserToken(adminBearer, {
      uid: adminUid,
      email: bootstrapAdminEmail,
      name: 'Directeur Pédagogique QA',
      emailVerified: true,
    });
    server.tokens.registerUserToken(studentBearer, {
      uid: studentUid,
      email: `${studentUid}@fahamni.test`,
      name: 'Yasmine Merabet',
      emailVerified: true,
    });
    server.tokens.registerUserToken(unverifiedBearer, {
      uid: unverifiedUid,
      email: `${unverifiedUid}@fahamni.test`,
      name: 'Unverified User',
      emailVerified: false,
    });

    const adminHeaders = {
      Authorization: `Bearer ${adminBearer}`,
      'Content-Type': 'application/json',
    };
    const studentHeaders = {
      Authorization: `Bearer ${studentBearer}`,
      'Content-Type': 'application/json',
    };

    const [seedSubject] = await db.select().from(subjects).limit(1);
    assert.ok(seedSubject, 'Baseline subject must exist in fahamni_test');

    let e2ePublishedExamId = 0;
    let e2ePublishedExamSlug = '';
    let e2eDraftExamId = 0;
    let e2eCourseId = 0;
    let e2eLessonId = 0;
    let e2eMcqId = 0;
    let e2eProblemId = 0;

    // Reset rate limit buckets before testing admin bootstrap workflow
    await db.execute(sql`DELETE FROM api_rate_limit_buckets`);

    // WORKFLOW 1: Administrator Bootstrap & Content Management
    await runWorkflow('E2E 01 — Admin Bootstrap & Content Management', async () => {
      // Bootstrap candidate signs in first as STUDENT
      const preMe = await httpJson<{ account: { role: string } }>(server!.baseUrl, '/api/me', {
        headers: adminHeaders,
      });
      assert.equal(preMe.status, 200);
      assert.equal(preMe.data.account.role, 'STUDENT');

      const bootStatus = await httpJson<{ hasActiveAdmin: boolean; bootstrapConfigured: boolean }>(
        server!.baseUrl,
        '/api/admin/bootstrap/status',
        { headers: adminHeaders }
      );
      assert.equal(bootStatus.status, 200);
      assert.equal(bootStatus.data.hasActiveAdmin, false);
      assert.equal(bootStatus.data.bootstrapConfigured, true);

      const bootRes = await httpJson<{ account: { role: string }; bootstrapped: boolean }>(
        server!.baseUrl,
        '/api/admin/bootstrap',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({ bootstrapToken }),
        }
      );
      assert.equal(bootRes.status, 200);
      assert.equal(bootRes.data.bootstrapped, true);
      assert.equal(bootRes.data.account.role, 'ADMIN');

      // Publish one official BAC exam + PDF, plus keep one DRAFT exam unpublished
      const pubExam = await httpJson<{ exam: { id: number; slug: string } }>(
        server!.baseUrl,
        '/api/admin/exams',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            title: `BAC 2025 Mathématiques E2E ${runId}`,
            arabicTitle: 'بكالوريا 2025 رياضيات',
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
      assert.equal(pubExam.status, 201);
      e2ePublishedExamId = pubExam.data.exam.id;
      e2ePublishedExamSlug = pubExam.data.exam.slug;
      createdExamIds.push(e2ePublishedExamId);

      const draftExam = await httpJson<{ exam: { id: number } }>(
        server!.baseUrl,
        '/api/admin/exams',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            title: `Draft Hidden Exam ${runId}`,
            program: 'BAC',
            year: 2025,
            subjectId: seedSubject.id,
            publicationStatus: 'DRAFT',
          }),
        }
      );
      assert.equal(draftExam.status, 201);
      e2eDraftExamId = draftExam.data.exam.id;
      createdExamIds.push(e2eDraftExamId);

      const pdfUp = await httpJson<{ document: { id: number } }>(
        server!.baseUrl,
        `/api/admin/exams/${e2ePublishedExamId}/upload-pdf`,
        {
          method: 'POST',
          headers: { ...adminHeaders, [ADMIN_CONFIRM_HEADER]: 'ADMIN_UPLOAD_EXAM_PDF' },
          body: JSON.stringify({
            filename: 'bac-2025-math-e2e.pdf',
            fileBase64: makeValidPdfBase64('BAC 2025 E2E Official Subject'),
            target: 'ORIGINAL_EXAM',
            visibility: 'AUTHENTICATED',
          }),
        }
      );
      assert.equal(pdfUp.status, 201);

      const courseRes = await httpJson<{ course: { id: number } }>(
        server!.baseUrl,
        '/api/admin/courses',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            title: `Fonctions & Suites E2E ${runId}`,
            description: 'Parcours complet 3AS pour validation E2E.',
            subjectId: seedSubject.id,
            estimatedMinutes: 60,
          }),
        }
      );
      assert.equal(courseRes.status, 201);
      e2eCourseId = courseRes.data.course.id;
      createdCourseIds.push(e2eCourseId);

      const lessonRes = await httpJson<{ lesson: { id: number } }>(
        server!.baseUrl,
        '/api/admin/lessons',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            courseId: e2eCourseId,
            title: `Leçon Suites E2E ${runId}`,
            contentMarkdown: 'Étude complète de la convergence et récurrence.',
            keyFormulas: ['\\lim_{n\\to\\infty} u_n = \\ell'],
            estimatedMinutes: 25,
          }),
        }
      );
      assert.equal(lessonRes.status, 201);
      e2eLessonId = lessonRes.data.lesson.id;
      createdLessonIds.push(e2eLessonId);

      const mcqRes = await httpJson<{ exercise: { id: number } }>(
        server!.baseUrl,
        '/api/admin/exercises',
        {
          method: 'POST',
          headers: adminHeaders,
          body: JSON.stringify({
            subjectId: seedSubject.id,
            exerciseType: 'MCQ',
            difficulty: 'Easy',
            sourceTag: `E2E-MCQ-${runId}`,
            promptText: 'Que vaut lim(1/n) quand n tend vers +∞ ?',
            options: [
              { label: 'A', text: '0' },
              { label: 'B', text: '+∞' },
            ],
            correctAnswer: 'A',
            explanationSummary: '1/n décroît vers 0.',
            points: 2,
          }),
        }
      );
      assert.equal(mcqRes.status, 201);
      e2eMcqId = mcqRes.data.exercise.id;
      createdExerciseIds.push(e2eMcqId);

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
            sourceTag: `E2E-PROB-${runId}`,
            promptText: 'Démontrer que la suite u_{n+1} = (u_n + 2)/2 converge vers 2.',
            options: [],
            correctAnswer: 'Suite bornée et monotone, point fixe l = 2.',
            explanationSummary: 'Récurrence + point fixe.',
            points: 4,
          }),
        }
      );
      assert.equal(probRes.status, 201);
      e2eProblemId = probRes.data.exercise.id;
      createdExerciseIds.push(e2eProblemId);

      return `Bootstrapped admin ${adminUid} and published exam #${e2ePublishedExamId}`;
    });

    // WORKFLOW 2: Google Authentication
    await runWorkflow('E2E 02 — Google Authentication & Verification Enforcement', async () => {
      const denied = await httpJson<{ code: string }>(server!.baseUrl, '/api/me', {
        headers: { Authorization: `Bearer ${unverifiedBearer}` },
      });
      assert.equal(denied.status, 403);
      assert.equal(denied.data.code, 'EMAIL_NOT_VERIFIED');

      const login = await httpJson<{
        account: { uid: string; role: string; studentProfile: { onboardingCompleted: boolean } };
      }>(server!.baseUrl, '/api/me', { headers: studentHeaders });
      assert.equal(login.status, 200);
      assert.equal(login.data.account.uid, studentUid);
      assert.equal(login.data.account.role, 'STUDENT');
      assert.equal(login.data.account.studentProfile.onboardingCompleted, false);
      return 'Verified Google sign-in auto-provisioned student and rejected unverified email';
    });

    // WORKFLOW 3: Student Onboarding
    await runWorkflow('E2E 03 — Student Onboarding', async () => {
      const res = await httpJson<{
        account: {
          studentProfile: {
            onboardingCompleted: boolean;
            educationLevel: string;
            wilaya: string;
            targetGrade: number;
          };
        };
      }>(server!.baseUrl, '/api/me/onboarding', {
        method: 'PUT',
        headers: studentHeaders,
        body: JSON.stringify({
          fullName: 'Yasmine Merabet',
          arabicName: 'ياسمين مرابط',
          preferredLang: 'fr',
          educationLevel: 'BAC',
          academicYear: '3AS',
          branch: 'Mathématiques',
          wilaya: '16 — Alger Centre',
          lycee: 'Lycée Hassiba Ben Bouali',
          dailyGoalMinutes: 90,
          targetGrade: 17,
          preferredDialect: 'mixte',
          pedagogicStyle: 'rigorous',
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(res.data.account.studentProfile.onboardingCompleted, true);
      assert.equal(res.data.account.studentProfile.educationLevel, 'BAC');
      assert.equal(res.data.account.studentProfile.targetGrade, 17);
      return 'Completed 3-step student onboarding with BAC Mathématiques profile';
    });

    // WORKFLOW 4: Profile Updates
    await runWorkflow('E2E 04 — Profile Updates & Escalation Guard', async () => {
      const esc = await httpJson<{ code: string }>(server!.baseUrl, '/api/me/profile', {
        method: 'PUT',
        headers: studentHeaders,
        body: JSON.stringify({ creditsDzd: 99999 }),
      });
      assert.equal(esc.status, 403);
      assert.equal(esc.data.code, 'PRIVILEGE_ESCALATION_BLOCKED');

      const upd = await httpJson<{
        account: { fullName: string; studentProfile: { dailyGoalMinutes: number } };
      }>(server!.baseUrl, '/api/me/profile', {
        method: 'PUT',
        headers: studentHeaders,
        body: JSON.stringify({
          fullName: 'Yasmine Merabet-Ali',
          dailyGoalMinutes: 120,
        }),
      });
      assert.equal(upd.status, 200);
      assert.equal(upd.data.account.fullName, 'Yasmine Merabet-Ali');
      assert.equal(upd.data.account.studentProfile.dailyGoalMinutes, 120);
      return 'Updated student profile settings while blocking privileged field tampering';
    });

    // WORKFLOW 5: Exam Archive Browsing
    await runWorkflow('E2E 05 — Exam Archive Browsing & Bookmarks', async () => {
      const list = await httpJson<{ exams: Array<{ id: number; slug: string }> }>(
        server!.baseUrl,
        '/api/exams?program=BAC',
        { headers: studentHeaders }
      );
      assert.equal(list.status, 200);
      assert.ok(list.data.exams.some((e) => e.id === e2ePublishedExamId));
      assert.ok(!list.data.exams.some((e) => e.id === e2eDraftExamId), 'Draft exam must stay hidden');

      const detail = await httpJson<{ exam: { id: number; viewCount: number } }>(
        server!.baseUrl,
        `/api/exams/${e2ePublishedExamSlug}`,
        { headers: studentHeaders }
      );
      assert.equal(detail.status, 200);
      assert.ok(detail.data.exam.viewCount >= 1);

      const draftDetail = await httpJson(server!.baseUrl, `/api/exams/${e2eDraftExamId}`, {
        headers: studentHeaders,
      });
      assert.equal(draftDetail.status, 404);

      const fav = await httpJson<{ isFavorite: boolean }>(
        server!.baseUrl,
        `/api/exams/${e2ePublishedExamId}/favorite`,
        { method: 'POST', headers: studentHeaders }
      );
      assert.equal(fav.data.isFavorite, true);

      const bm = await httpJson<{ isBookmarked: boolean }>(
        server!.baseUrl,
        `/api/exams/${e2ePublishedExamId}/bookmark`,
        { method: 'POST', headers: studentHeaders }
      );
      assert.equal(bm.data.isBookmarked, true);
      return 'Browsed published archive, verified draft exclusion & toggled favorite/bookmark';
    });

    // WORKFLOW 6: PDF Viewing & Downloading
    await runWorkflow('E2E 06 — PDF Viewing & Downloading', async () => {
      const inlineRes = await fetch(`${server!.baseUrl}/api/exams/${e2ePublishedExamSlug}/pdf`, {
        headers: { Authorization: `Bearer ${studentBearer}` },
      });
      assert.equal(inlineRes.status, 200);
      assert.equal(inlineRes.headers.get('content-type'), 'application/pdf');
      assert.ok(
        (inlineRes.headers.get('content-disposition') || '').startsWith('inline'),
        'Inline PDF view must use inline Content-Disposition'
      );
      const inlineBytes = Buffer.from(await inlineRes.arrayBuffer());
      assert.equal(inlineBytes.subarray(0, 5).toString('utf8'), '%PDF-');

      const dlRes = await fetch(`${server!.baseUrl}/api/exams/${e2ePublishedExamSlug}/pdf?download=1`, {
        headers: { Authorization: `Bearer ${studentBearer}` },
      });
      assert.equal(dlRes.status, 200);
      assert.ok(
        (dlRes.headers.get('content-disposition') || '').startsWith('attachment'),
        'Download request must use attachment Content-Disposition'
      );
      assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');

      const [examRow] = await db
        .select({ downloadCount: exams.downloadCount })
        .from(exams)
        .where(eq(exams.id, e2ePublishedExamId));
      assert.equal(examRow.downloadCount, 1);
      return 'Streamed inline & attachment PDF bytes with incremented downloadCount';
    });

    // WORKFLOW 7: Practice Exercises
    await runWorkflow('E2E 07 — Practice Exercises & Solution Protection', async () => {
      const exDetail = await httpJson<{ exercise: { id: number; correctAnswer?: string } }>(
        server!.baseUrl,
        `/api/practice/exercises/${e2eMcqId}`,
        { headers: studentHeaders }
      );
      assert.equal(exDetail.status, 200);
      assert.equal(exDetail.data.exercise.correctAnswer, undefined);

      const mcqSubmit = await httpJson<{
        isCorrect: boolean;
        correctAnswer: string;
        earnedPoints: number;
        maxPoints: number;
      }>(server!.baseUrl, '/api/practice/submit-answer', {
        method: 'POST',
        headers: { ...studentHeaders, 'Idempotency-Key': `e2e-mcq-${runId}` },
        body: JSON.stringify({ exerciseId: e2eMcqId, answer: 'A', timeSpentSeconds: 25 }),
      });
      assert.equal(mcqSubmit.status, 200);
      assert.equal(mcqSubmit.data.isCorrect, true);
      assert.equal(mcqSubmit.data.correctAnswer, 'A');

      const probSubmit = await httpJson<{
        isCorrect: boolean;
        earnedPoints: number;
        maxPoints: number;
      }>(
        server!.baseUrl,
        '/api/practice/submit-answer',
        {
          method: 'POST',
          headers: { ...studentHeaders, 'Idempotency-Key': `e2e-prob-${runId}` },
          body: JSON.stringify({
            exerciseId: e2eProblemId,
            answer: 'Par récurrence, u_n est majorée par 2 et croissante, donc converge vers 2.',
            timeSpentSeconds: 110,
          }),
        }
      );
      assert.equal(probSubmit.status, 200);
      assert.ok(
        probSubmit.data.earnedPoints > 0 &&
          probSubmit.data.earnedPoints <= probSubmit.data.maxPoints
      );
      return `Solved MCQ (${mcqSubmit.data.earnedPoints}pt) and AI-graded problem (${probSubmit.data.earnedPoints}/${probSubmit.data.maxPoints}pt)`;
    });

    // WORKFLOW 8: AI Tutor Conversations
    await runWorkflow('E2E 08 — AI Tutor Conversations & PDF Export', async () => {
      const conv = await httpJson<{ conversation: { id: number } }>(
        server!.baseUrl,
        '/api/tutor/conversations',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ title: 'Révision BAC Suites', subjectName: 'Mathématiques', dialect: 'fr' }),
        }
      );
      assert.equal(conv.status, 201);
      const convId = conv.data.conversation.id;

      const solve1 = await httpJson<{
        intro: string;
        persisted: { assistantMessageId: number; messageCount: number };
      }>(server!.baseUrl, '/api/tutor/solve', {
        method: 'POST',
        headers: { ...studentHeaders, 'Idempotency-Key': `e2e-solve1-${runId}` },
        body: JSON.stringify({
          conversationId: convId,
          message: 'Explique-moi le théorème de convergence monotone pour le BAC.',
          subject: 'Mathématiques',
          dialect: 'fr',
          tone: 'socratic',
        }),
      });
      assert.equal(solve1.status, 200);
      assert.ok(solve1.data.persisted.messageCount >= 2);

      const solve2 = await httpJson<{ persisted: { messageCount: number } }>(
        server!.baseUrl,
        '/api/tutor/solve',
        {
          method: 'POST',
          headers: { ...studentHeaders, 'Idempotency-Key': `e2e-solve2-${runId}` },
          body: JSON.stringify({
            conversationId: convId,
            message: 'Et si la suite est décroissante et minorée ?',
            subject: 'Mathématiques',
            dialect: 'fr',
            tone: 'direct',
          }),
        }
      );
      assert.equal(solve2.status, 200);
      assert.ok(solve2.data.persisted.messageCount > solve1.data.persisted.messageCount);

      const fb = await httpJson(
        server!.baseUrl,
        `/api/tutor/messages/${solve1.data.persisted.assistantMessageId}/feedback`,
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ rating: 1 }),
        }
      );
      assert.equal(fb.status, 200);

      const expPdf = await fetch(
        `${server!.baseUrl}/api/tutor/conversations/${convId}/export-pdf`,
        { headers: { Authorization: `Bearer ${studentBearer}` } }
      );
      assert.equal(expPdf.status, 200);
      const bytes = Buffer.from(await expPdf.arrayBuffer());
      assert.equal(bytes.subarray(0, 5).toString('utf8'), '%PDF-');
      return `Completed multi-turn AI conversation #${convId}, rated response & exported PDF`;
    });

    // WORKFLOW 9: AI Grading (Mock Exam Copy)
    await runWorkflow('E2E 09 — AI Exam Copy Grading & Mock Attempt Persistence', async () => {
      const mockSess = await httpJson<{ session: { id: number } }>(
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
      assert.equal(mockSess.status, 201);
      const sessionId = mockSess.data.session.id;

      const grade = await httpJson<{ score: number; maxScore: number }>(
        server!.baseUrl,
        '/api/exam/grade',
        {
          method: 'POST',
          headers: { ...studentHeaders, 'Idempotency-Key': `e2e-grade-${runId}` },
          body: JSON.stringify({
            exerciseId: 'ex1',
            mockSessionId: sessionId,
            studentAnswer: 'u_0 = 1 < 3 et f strictement croissante donc u_n converge vers 3.',
            imageBase64: SAMPLE_1X1_PNG_BASE64,
            imageMimeType: 'image/png',
          }),
        }
      );
      assert.equal(grade.status, 200);
      assert.ok(grade.data.score > 0 && grade.data.score <= grade.data.maxScore);

      const attempt = await httpJson<{ attempt: { score: number } }>(
        server!.baseUrl,
        '/api/practice/mock-attempts',
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ sessionId, idempotencyKey: `e2e-mock-${runId}` }),
        }
      );
      assert.equal(attempt.status, 201);
      assert.equal(attempt.data.attempt.score, grade.data.score);
      return `Graded handwritten mock exercise (${grade.data.score}/${grade.data.maxScore}) & recorded attempt`;
    });

    // WORKFLOW 10: Study Progress & Learning Analytics
    await runWorkflow('E2E 10 — Study Progress, Analytics & Achievements', async () => {
      const lessonProg = await httpJson<{ progress: { status: string } }>(
        server!.baseUrl,
        `/api/learning/lessons/${e2eLessonId}/progress`,
        {
          method: 'POST',
          headers: studentHeaders,
          body: JSON.stringify({ status: 'MASTERED', studyMinutesDelta: 20 }),
        }
      );
      assert.equal(lessonProg.status, 200);

      const studySess = await httpJson<{ dailyGoalProgress: { loggedMinutesToday: number } }>(
        server!.baseUrl,
        '/api/dashboard/study-sessions',
        {
          method: 'POST',
          headers: { ...studentHeaders, 'Idempotency-Key': `e2e-sess-${runId}` },
          body: JSON.stringify({ durationMinutes: 70, label: 'Session BAC E2E' }),
        }
      );
      assert.equal(studySess.status, 201);
      assert.ok(studySess.data.dailyGoalProgress.loggedMinutesToday >= 70);

      const analytics = await httpJson<{
        summary: { totalStudyMinutes: number; totalExercisesSolved: number };
      }>(server!.baseUrl, '/api/progress/analytics?timeframe=week', {
        headers: studentHeaders,
      });
      assert.equal(analytics.status, 200);
      assert.ok(analytics.data.summary.totalStudyMinutes >= 30);
      assert.ok(analytics.data.summary.totalExercisesSolved >= 2);

      const ach = await httpJson<{ summary: { unlockedCount: number; totalCount: number } }>(
        server!.baseUrl,
        '/api/achievements',
        { headers: studentHeaders }
      );
      assert.equal(ach.status, 200);
      assert.ok(ach.data.summary.unlockedCount >= 1);
      return `Tracked ${analytics.data.summary.totalStudyMinutes} min study & unlocked ${ach.data.summary.unlockedCount} badge(s)`;
    });

    // WORKFLOW 11: Wallet Top-ups (Chargily + HMAC Webhook)
    await runWorkflow('E2E 11 — Wallet Top-ups via Hosted Checkout & Signed Webhook', async () => {
      const topup = await withMockedFetch(
        async () =>
          new Response(
            JSON.stringify({
              id: `chk_e2e_${runId}`,
              checkout_url: `https://pay.chargily.net/test/checkouts/chk_e2e_${runId}`,
            }),
            { status: 201, headers: { 'Content-Type': 'application/json' } }
          ),
        () =>
          httpJson<{ payment: { referenceCode: string; checkoutUrl: string } }>(
            server!.baseUrl,
            '/api/subscriptions/topup',
            {
              method: 'POST',
              headers: { ...studentHeaders, 'Idempotency-Key': `e2e-topup-${runId}` },
              body: JSON.stringify({ amountDzd: 2000, paymentMethod: 'EDAHABIA' }),
            }
          )
      );
      assert.equal(topup.status, 202);
      const refCode = topup.data.payment.referenceCode;

      const bodyStr = JSON.stringify({
        id: `evt_e2e_${runId}`,
        type: 'checkout.paid',
        data: {
          id: `chk_e2e_${runId}`,
          amount: 2000,
          currency: 'dzd',
          status: 'paid',
          metadata: {
            referenceCode: refCode,
            customerUid: studentUid,
          },
        },
      });
      const sig = signChargilyWebhook(bodyStr, webhookSecret);
      const settle = await httpJson<{ outcome: string; creditsDzd: number }>(
        server!.baseUrl,
        '/api/payments/webhook',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', signature: sig },
          body: bodyStr,
        }
      );
      assert.equal(settle.status, 200);
      assert.equal(settle.data.outcome, 'SETTLED');
      assert.equal(settle.data.creditsDzd, 3250);
      return `Credited 2000 DZD atomically via webhook for ${refCode} (balance 3250 DZD)`;
    });

    // WORKFLOW 12: Subscription Activation from Wallet DZD
    await runWorkflow('E2E 12 — Subscription Activation via Wallet DZD', async () => {
      const subRes = await httpJson<{
        subscription: { planTier: string };
        creditsDzd: number;
        settlementRequired: boolean;
      }>(server!.baseUrl, '/api/subscriptions/change-plan', {
        method: 'POST',
        headers: { ...studentHeaders, 'Idempotency-Key': `e2e-sub-${runId}` },
        body: JSON.stringify({
          planTier: 'STUDENT_PRO',
          billingCycle: 'MONTHLY',
          paymentMethod: 'WALLET_DZD',
        }),
      });
      assert.equal(subRes.status, 201);
      assert.equal(subRes.data.settlementRequired, false);
      assert.equal(subRes.data.subscription.planTier, 'STUDENT_PRO');
      assert.equal(subRes.data.creditsDzd, 1750);

      const overview = await httpJson<{
        planTier: string;
        creditsDzd: number;
        entitlements: { aiDailyLimit: number };
        walletLedger: Array<{ deltaDzd: number }>;
      }>(server!.baseUrl, '/api/subscriptions/me', { headers: studentHeaders });
      assert.equal(overview.status, 200);
      assert.equal(overview.data.planTier, 'STUDENT_PRO');
      assert.equal(overview.data.creditsDzd, 1750);
      assert.equal(overview.data.entitlements.aiDailyLimit, 100);
      assert.ok(overview.data.walletLedger.length >= 2);
      return `Activated STUDENT_PRO (100 AI/day, 1750 DZD remaining) on ${dbName}`;
    });

    console.log(`\nALL ${results.length}/12 CRITICAL E2E WORKFLOWS PASSED.`);
  } finally {
    if (prevBootstrapEmail === undefined) delete process.env.ADMIN_BOOTSTRAP_EMAIL;
    else process.env.ADMIN_BOOTSTRAP_EMAIL = prevBootstrapEmail;
    if (prevBootstrapToken === undefined) delete process.env.ADMIN_BOOTSTRAP_TOKEN;
    else process.env.ADMIN_BOOTSTRAP_TOKEN = prevBootstrapToken;

    if (server) {
      await server.close().catch(() => undefined);
    }
    if (createdExerciseIds.length > 0) {
      await db.delete(exercises).where(inArray(exercises.id, createdExerciseIds)).catch(() => undefined);
    }
    if (createdLessonIds.length > 0) {
      await db.delete(lessons).where(inArray(lessons.id, createdLessonIds)).catch(() => undefined);
    }
    if (createdCourseIds.length > 0) {
      await db.delete(courses).where(inArray(courses.id, createdCourseIds)).catch(() => undefined);
    }
    if (createdExamIds.length > 0) {
      await db.delete(exams).where(inArray(exams.id, createdExamIds)).catch(() => undefined);
    }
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
    storageScope.restore();
  }
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('e2e-critical-workflows failure:', err);
    process.exit(1);
  });
