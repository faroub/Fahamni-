import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  auditLogs,
  courses,
  documents,
  examSolutions,
  exams,
  exercises,
  lessons,
  mockExamGrades,
  mockExamSessions,
  profiles,
  quizAnswers,
  quizAttempts,
  studentProgress,
  subjects,
} from '../src/db/schema.ts';
import { getOrCreateUserAccount } from '../src/db/users.ts';
import {
  AssessmentError,
  createMockExamSession,
  findPracticeAttemptByIdempotencyKey,
  getExerciseById,
  getPublicExerciseById,
  gradeAndPersistExerciseAnswer,
  listPracticeExercises,
  recordMockExamAttempt,
  updateMockExamSessionSujet,
  upsertMockExamSessionGrade,
  verifyMockExamSessionForGrading,
} from '../src/db/practice.ts';
import {
  getExamDetailAndTrackView,
  toggleExamBookmark,
  toggleExamFavorite,
  toggleExamMastered,
} from '../src/db/exams.ts';
import {
  getDocumentBinaryForUser,
  getDocumentStorageRoot,
  uploadAndLinkExamPdf,
} from '../src/db/documents.ts';
import { updateLessonProgress } from '../src/db/learning.ts';
import { getStudentProgressAnalytics } from '../src/db/progress.ts';
import { getWeeklyTopStudentsLeaderboard } from '../src/db/leaderboard.ts';
import {
  MAX_MANUAL_STUDY_MINUTES_PER_DAY,
  persistStudyGoalProgress,
} from '../src/services/studyGoalService.ts';
import {
  createExamGradeOutputSchema,
  createPracticeGradeOutputSchema,
  examGradeRequestSchema,
  parseAndValidateAiJson,
  practiceSubmitAnswerRequestSchema,
  resolveAuthoritativeExamExercise,
  validateRequestPayload,
} from '../src/services/aiSecurityService.ts';
import {
  assertValidQuarterPointScore,
  hasValidDecimalPrecision,
  isQuarterPointIncrement,
  validateAndNormalizeAiScore,
} from '../src/services/gradingValidation.ts';

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];
const createdProfileUids: string[] = [];
const createdExerciseIds: number[] = [];
const createdExamIds: number[] = [];
const createdDocumentIds: number[] = [];
const createdLessonIds: number[] = [];
const createdDiskFiles: string[] = [];

async function runTest(name: string, fn: () => Promise<string>) {
  try {
    const details = await fn();
    results.push({ name, passed: true, details });
    console.log(`PASS: ${name} — ${details}`);
  } catch (err) {
    const details = err instanceof Error ? err.stack || err.message : String(err);
    results.push({ name, passed: false, details });
    console.error(`FAIL: ${name}\n${details}`);
  }
}

async function createEphemeralStudent(prefix: string) {
  const uid = `t6-${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  const email = `${uid}@test.fahamni.local`;
  createdProfileUids.push(uid);
  const account = await getOrCreateUserAccount({
    uid,
    email,
    emailVerified: true,
    displayName: `Student ${prefix}`,
  });
  return account;
}

async function createEphemeralAdmin(prefix: string) {
  const account = await createEphemeralStudent(prefix);
  await db.update(profiles).set({ role: 'ADMIN' }).where(eq(profiles.uid, account.uid));
  return { ...account, role: 'ADMIN' as const };
}

async function getAnySubjectId(): Promise<number> {
  const [sub] = await db.select({ id: subjects.id }).from(subjects).limit(1);
  assert.ok(sub, 'Expected at least one seeded subject in database');
  return sub.id;
}

function buildMinimalValidPdf(tag: string): Buffer {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n% ${tag}\n%%EOF\n`,
    'utf8'
  );
}

async function main() {
  console.log('=== TASK 06: Practice, Exam & Grading Security Regression Suite ===\n');

  try {
    const subjectId = await getAnySubjectId();

    // 1. Unpublished exercise access blocked across retrieval, listing, hint resolution & submission
    await runTest('1. Unpublished exercises blocked everywhere & audited', async () => {
      const student = await createEphemeralStudent('unpub-ex');

      const [draftEx] = await db
        .insert(exercises)
        .values({
          subjectId,
          exerciseType: 'MCQ',
          difficulty: 'MEDIUM',
          sourceTag: 'DRAFT-TAG-2026',
          promptText: 'Secret draft BAC question?',
          formulaLatex: 'x^2 = 4',
          optionsJson: [
            { label: 'A', text: '2' },
            { label: 'B', text: '4' },
          ],
          correctAnswer: 'A',
          explanationJson: { summary: 'Secret draft answer' },
          trapTip: 'Secret trap',
          points: 2,
          isPublished: false,
        })
        .returning();
      createdExerciseIds.push(draftEx.id);

      // Default getExerciseById MUST fail closed (null)
      const hiddenDefault = await getExerciseById(draftEx.id);
      assert.equal(hiddenDefault, null, 'getExerciseById must not return unpublished exercises by default');

      // Explicit admin flag still works
      const adminVisible = await getExerciseById(draftEx.id, { includeUnpublished: true });
      assert.ok(adminVisible && adminVisible.exercise.id === draftEx.id);

      // Public single lookup returns null
      const hiddenPublic = await getPublicExerciseById(draftEx.id);
      assert.equal(hiddenPublic, null, 'getPublicExerciseById must return null for unpublished exercises');

      // Catalog listing excludes unpublished exercise
      const catalog = await listPracticeExercises();
      assert.equal(
        catalog.exercises.some((e) => e.id === draftEx.id),
        false,
        'listPracticeExercises must exclude unpublished exercises'
      );

      // Authoritative exam/exercise resolver for /api/exam/grade rejects unpublished DB exercise IDs
      const resolvedForGrade = await resolveAuthoritativeExamExercise(String(draftEx.id));
      assert.equal(
        resolvedForGrade,
        null,
        'resolveAuthoritativeExamExercise must reject unpublished exercise IDs'
      );

      // Submission to unpublished exercise fails closed (null) and records audit log
      const submitRes = await gradeAndPersistExerciseAnswer({
        uid: student.uid,
        exerciseId: draftEx.id,
        submittedAnswer: 'A',
        timeSpentSeconds: 20,
        idempotencyKey: `unpub-${crypto.randomUUID()}`,
      });
      assert.equal(submitRes, null, 'gradeAndPersistExerciseAnswer must reject unpublished exercises');

      const attempts = await db
        .select()
        .from(quizAttempts)
        .where(eq(quizAttempts.profileUid, student.uid));
      assert.equal(attempts.length, 0, 'No quiz_attempts row may be created for unpublished exercise');

      const [auditRow] = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.actorUid, student.uid),
            eq(auditLogs.action, 'UNAUTHORIZED_UNPUBLISHED_EXERCISE_ACCESS')
          )
        )
        .limit(1);
      assert.ok(auditRow, 'Unauthorized unpublished exercise submission must be audited');

      return 'Unpublished exercise blocked in getExerciseById, getPublicExerciseById, list, exam resolver, and submission (audited)';
    });

    // 2. Correct answers, explanations, and trap tips are inaccessible before submission
    await runTest('2. Correct answers & grading references hidden before submission, revealed after', async () => {
      const student = await createEphemeralStudent('pre-sub');

      const [pubMcq] = await db
        .insert(exercises)
        .values({
          subjectId,
          exerciseType: 'MCQ',
          difficulty: 'EASY',
          sourceTag: 'BAC-MCQ-SEC',
          promptText: 'Solve 2x = 10',
          formulaLatex: '2x = 10',
          optionsJson: [
            { label: 'A', text: '5' },
            { label: 'B', text: '10' },
          ],
          correctAnswer: 'A',
          explanationJson: { summary: 'Divide both sides by 2.' },
          trapTip: 'Do not multiply instead of divide.',
          points: 2,
          isPublished: true,
        })
        .returning();
      createdExerciseIds.push(pubMcq.id);

      const publicSingle = (await getPublicExerciseById(pubMcq.id)) as unknown as Record<string, unknown>;
      assert.ok(publicSingle, 'Published exercise must be retrievable');
      assert.equal('correctAnswer' in publicSingle, false, 'correctAnswer must never be exposed pre-submission');
      assert.equal('explanationJson' in publicSingle, false, 'explanationJson must never be exposed pre-submission');
      assert.equal('trapTip' in publicSingle, false, 'trapTip must never be exposed pre-submission');

      const catalog = await listPracticeExercises({ type: 'MCQ' });
      const listedItem = catalog.exercises.find((e) => e.id === pubMcq.id) as unknown as Record<string, unknown>;
      assert.ok(listedItem, 'Published exercise must appear in catalog');
      assert.equal('correctAnswer' in listedItem, false, 'Catalog must strip correctAnswer');
      assert.equal('explanationJson' in listedItem, false, 'Catalog must strip explanationJson');
      assert.equal('trapTip' in listedItem, false, 'Catalog must strip trapTip');

      // Submit valid answer -> reveals correctAnswer, explanation, trapTip
      const outcome = await gradeAndPersistExerciseAnswer({
        uid: student.uid,
        exerciseId: pubMcq.id,
        submittedAnswer: 'a',
        timeSpentSeconds: 18,
        idempotencyKey: `mcq-ok-${crypto.randomUUID()}`,
      });
      assert.ok(outcome);
      assert.equal(outcome.isCorrect, true);
      assert.equal(outcome.earnedPoints, 2);
      assert.equal(outcome.maxPoints, 2);
      assert.equal(outcome.correctAnswer, 'A');
      assert.equal(outcome.trapTip, 'Do not multiply instead of divide.');
      assert.equal((outcome.explanation as { summary?: string }).summary, 'Divide both sides by 2.');

      return 'Pre-submission responses strip answer/explanation/trapTip; post-submission MCQ grading reveals them';
    });

    // 3. AI score validation: bounds, 0.25-pt increments, precision, criteria consistency & preserved workflows
    await runTest('3. Score validation (bounds, 0.25-pt, precision, criteria sum) & manual/AI workflows preserved', async () => {
      const student = await createEphemeralStudent('score-val');

      // Helper precision & increment checks
      assert.equal(hasValidDecimalPrecision(3.25), true);
      assert.equal(hasValidDecimalPrecision(3.333), false);
      assert.equal(isQuarterPointIncrement(3.75), true);
      assert.equal(isQuarterPointIncrement(3.3), false);

      // Reject > max, < 0, NaN, non-0.25, >2 decimals
      assert.throws(() => assertValidQuarterPointScore(4.25, 4), AssessmentError);
      assert.throws(() => assertValidQuarterPointScore(-0.25, 4), AssessmentError);
      assert.throws(() => assertValidQuarterPointScore(Number.NaN, 4), AssessmentError);
      assert.throws(() => assertValidQuarterPointScore(1.3, 4), AssessmentError);
      assert.throws(() => assertValidQuarterPointScore(1.333, 4), AssessmentError);
      assert.equal(assertValidQuarterPointScore(3.75, 4), 3.75);

      // validateAndNormalizeAiScore rejects extreme precision & out-of-range
      assert.equal(validateAndNormalizeAiScore(5.5, 4).ok, false);
      assert.equal(validateAndNormalizeAiScore(1.33333, 4).ok, false);
      const normRes = validateAndNormalizeAiScore(2.25, 4);
      assert.equal(normRes.ok, true);
      if (normRes.ok) assert.equal(normRes.normalized, 2.25);

      // Zod AI grading output schemas reject manipulated AI outputs
      const pracSchema = createPracticeGradeOutputSchema(5);
      assert.throws(() =>
        parseAndValidateAiJson(
          JSON.stringify({ score: 6, feedback: 'Over max' }),
          pracSchema,
          { endpoint: '/api/practice/submit-answer' }
        )
      );
      assert.throws(() =>
        parseAndValidateAiJson(
          JSON.stringify({ score: 2.333, feedback: 'Excessive precision' }),
          pracSchema,
          { endpoint: '/api/practice/submit-answer' }
        )
      );
      const validPracAi = parseAndValidateAiJson(
        JSON.stringify({ score: 3.75, feedback: 'Good proof.' }),
        pracSchema,
        { endpoint: '/api/practice/submit-answer' }
      );
      assert.equal(validPracAi.score, 3.75);

      // Exam grade AI output schema rejects criteria sum > maxScore and inconsistent total
      const examSchema = createExamGradeOutputSchema(4);
      assert.throws(() =>
        parseAndValidateAiJson(
          JSON.stringify({
            score: 4,
            maxScore: 4,
            criteria: [
              { label: 'Step 1', awarded: 3, max: 3, comment: 'ok' },
              { label: 'Step 2', awarded: 2, max: 2, comment: 'sum max=5 > 4' },
            ],
            feedbackDarijaFr: 'Good',
            missingSteps: [],
          }),
          examSchema,
          { endpoint: '/api/exam/grade' }
        )
      );
      assert.throws(() =>
        parseAndValidateAiJson(
          JSON.stringify({
            score: 4,
            maxScore: 4,
            criteria: [
              { label: 'Step 1', awarded: 1, max: 2, comment: 'partial' },
              { label: 'Step 2', awarded: 1, max: 2, comment: 'partial' },
            ],
            feedbackDarijaFr: 'Inflated total 4 != 2',
            missingSteps: [],
          }),
          examSchema,
          { endpoint: '/api/exam/grade' }
        )
      );
      const validExamAi = parseAndValidateAiJson(
        JSON.stringify({
          score: 3.5,
          maxScore: 4,
          criteria: [
            { label: 'Step 1', awarded: 2, max: 2, comment: 'Correct' },
            { label: 'Step 2', awarded: 1.5, max: 2, comment: 'Minor sign slip' },
          ],
          feedbackDarijaFr: 'Très bon raisonnement.',
          missingSteps: ['Vérifier le signe final'],
        }),
        examSchema,
        { endpoint: '/api/exam/grade' }
      );
      assert.equal(validExamAi.score, 3.5);

      // Client-supplied score/maxPoints fields rejected by strict request schemas
      const forgedSubmit = validateRequestPayload(practiceSubmitAnswerRequestSchema, {
        exerciseId: 1,
        answer: 'A',
        timeSpentSeconds: 10,
        earnedPoints: 20,
      });
      assert.equal(forgedSubmit.ok, false);

      const forgedExamGrade = validateRequestPayload(examGradeRequestSchema, {
        exerciseId: 'ex1',
        studentAnswer: 'My answer',
        maxScore: 100,
      });
      assert.equal(forgedExamGrade.ok, false);

      // DB-level PROBLEM_SOLVING rejects out-of-bounds / non-0.25 / missing score, accepts valid 0.25-pt score
      const [psEx] = await db
        .insert(exercises)
        .values({
          subjectId,
          exerciseType: 'PROBLEM_SOLVING',
          difficulty: 'HARD',
          sourceTag: 'BAC-PS-SEC',
          promptText: 'Prove convergence of u_n.',
          formulaLatex: 'u_{n+1} = \\frac{1}{3}u_n + 2',
          optionsJson: [],
          correctAnswer: 'Converges to 3',
          explanationJson: { summary: 'Bounded and increasing.' },
          trapTip: 'Prove monotonicity first.',
          points: 4,
          isPublished: true,
        })
        .returning();
      createdExerciseIds.push(psEx.id);

      const [tfEx] = await db
        .insert(exercises)
        .values({
          subjectId,
          exerciseType: 'TRUE_FALSE',
          difficulty: 'EASY',
          sourceTag: 'BAC-TF-SEC',
          promptText: 'e^0 = 1',
          formulaLatex: 'e^0 = 1',
          optionsJson: [
            { label: 'TRUE', text: 'Vrai' },
            { label: 'FALSE', text: 'Faux' },
          ],
          correctAnswer: 'TRUE',
          explanationJson: { summary: 'Any nonzero base to 0 is 1.' },
          trapTip: '',
          points: 1,
          isPublished: true,
        })
        .returning();
      createdExerciseIds.push(tfEx.id);

      await assert.rejects(
        gradeAndPersistExerciseAnswer({
          uid: student.uid,
          exerciseId: psEx.id,
          submittedAnswer: 'Proof attempt',
          timeSpentSeconds: 60,
          aiGradedScore: 4.5, // exceeds 4
        }),
        AssessmentError
      );
      await assert.rejects(
        gradeAndPersistExerciseAnswer({
          uid: student.uid,
          exerciseId: psEx.id,
          submittedAnswer: 'Proof attempt',
          timeSpentSeconds: 60,
          aiGradedScore: 2.3, // not 0.25 increment
        }),
        AssessmentError
      );
      await assert.rejects(
        gradeAndPersistExerciseAnswer({
          uid: student.uid,
          exerciseId: psEx.id,
          submittedAnswer: 'Proof attempt',
          timeSpentSeconds: 60,
        }),
        AssessmentError
      );

      // Valid PROBLEM_SOLVING & TRUE_FALSE workflows succeed
      const psOk = await gradeAndPersistExerciseAnswer({
        uid: student.uid,
        exerciseId: psEx.id,
        submittedAnswer: 'u_n < 3 by induction and increasing.',
        timeSpentSeconds: 95,
        aiGradedScore: 3.25,
        aiFeedback: 'Solide démonstration.',
        idempotencyKey: `ps-ok-${crypto.randomUUID()}`,
      });
      assert.ok(psOk && psOk.earnedPoints === 3.25 && psOk.maxPoints === 4 && psOk.isCorrect === true);

      const tfOk = await gradeAndPersistExerciseAnswer({
        uid: student.uid,
        exerciseId: tfEx.id,
        submittedAnswer: 'TRUE',
        timeSpentSeconds: 10,
        idempotencyKey: `tf-ok-${crypto.randomUUID()}`,
      });
      assert.ok(tfOk && tfOk.earnedPoints === 1 && tfOk.isCorrect === true);

      return 'All out-of-range/precision/increment/criteria-sum manipulations rejected; MCQ, TRUE_FALSE, PROBLEM_SOLVING & exam grading preserved';
    });

    // 4. Server-authoritative mock exam sessions: ownership, sujet enforcement, single-shot & anti-fabrication
    await runTest('4. Mock exam ownership, sujet lock, server-computed totals & single-shot recording', async () => {
      const owner = await createEphemeralStudent('mock-owner');
      const intruder = await createEphemeralStudent('mock-intruder');

      const session = await createMockExamSession({
        uid: owner.uid,
        sujetNumber: 1,
        subjectName: 'Mathématiques',
        wilayaLabel: 'Alger',
        plannedDurationSeconds: 12600,
      });

      // Switch to Sujet 2 allowed BEFORE any grade
      const switched = await updateMockExamSessionSujet({
        uid: owner.uid,
        sessionId: session.id,
        sujetNumber: 2,
      });
      assert.equal(switched.sujetNumber, 2);

      // Intruder cannot switch sujet, grade, or submit owner's session
      await assert.rejects(
        updateMockExamSessionSujet({ uid: intruder.uid, sessionId: session.id, sujetNumber: 1 }),
        (err: unknown) => err instanceof AssessmentError && err.statusCode === 403
      );
      await assert.rejects(
        verifyMockExamSessionForGrading({ uid: intruder.uid, sessionId: session.id, exerciseId: 's2-ex1' }),
        (err: unknown) => err instanceof AssessmentError && err.statusCode === 403
      );
      await assert.rejects(
        recordMockExamAttempt({ uid: intruder.uid, sessionId: session.id }),
        (err: unknown) => err instanceof AssessmentError && err.statusCode === 403
      );

      // Sujet 1 exercise rejected on a Sujet 2 session
      await assert.rejects(
        verifyMockExamSessionForGrading({ uid: owner.uid, sessionId: session.id, exerciseId: 'ex1' }),
        (err: unknown) => err instanceof AssessmentError && err.code === 'EXERCISE_NOT_IN_SUJET'
      );

      // Grade two Sujet 2 exercises (s2-ex1 max 4, s2-ex2 max 5)
      await upsertMockExamSessionGrade({
        uid: owner.uid,
        sessionId: session.id,
        exerciseId: 's2-ex1',
        score: 3.5,
        maxScore: 4,
        criteria: [{ label: 'Proba', awarded: 3.5, max: 4, comment: 'Bon' }],
        feedback: 'Bien.',
      });
      // Re-grading updates score rather than double-counting
      await upsertMockExamSessionGrade({
        uid: owner.uid,
        sessionId: session.id,
        exerciseId: 's2-ex1',
        score: 3.75,
        maxScore: 4,
        criteria: [{ label: 'Proba', awarded: 3.75, max: 4, comment: 'Corrigé' }],
        feedback: 'Mieux.',
      });
      await upsertMockExamSessionGrade({
        uid: owner.uid,
        sessionId: session.id,
        exerciseId: 's2-ex2',
        score: 4.5,
        maxScore: 5,
        criteria: [{ label: 'Espace', awarded: 4.5, max: 5, comment: 'Très bien' }],
        feedback: 'Solide.',
      });

      // Switching sujet AFTER grading begins is rejected (409)
      await assert.rejects(
        updateMockExamSessionSujet({ uid: owner.uid, sessionId: session.id, sujetNumber: 1 }),
        (err: unknown) => err instanceof AssessmentError && err.code === 'MOCK_SESSION_LOCKED_AFTER_GRADING'
      );

      // Finalize mock attempt — total MUST be 3.75 + 4.5 = 8.25 / 20
      const idemKey = `mock-final-${crypto.randomUUID()}`;
      const recorded = await recordMockExamAttempt({
        uid: owner.uid,
        sessionId: session.id,
        idempotencyKey: idemKey,
      });
      assert.equal(recorded.idempotentReplay, false);
      assert.equal(recorded.attempt.score, 8.25);
      assert.equal(recorded.attempt.maxScore, 20);
      assert.equal(recorded.gradedExercisesCount, 2);
      assert.equal(recorded.totalExercisesCount, 4);

      // Same idempotency key replays cleanly without duplicating
      const replay = await recordMockExamAttempt({
        uid: owner.uid,
        sessionId: session.id,
        idempotencyKey: idemKey,
      });
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.attempt.id, recorded.attempt.id);

      // Different key or no key after submission is rejected with 409
      await assert.rejects(
        recordMockExamAttempt({
          uid: owner.uid,
          sessionId: session.id,
          idempotencyKey: `mock-dup-${crypto.randomUUID()}`,
        }),
        (err: unknown) => err instanceof AssessmentError && err.code === 'MOCK_SESSION_ALREADY_SUBMITTED'
      );

      // Grading after submission is also rejected
      await assert.rejects(
        verifyMockExamSessionForGrading({ uid: owner.uid, sessionId: session.id, exerciseId: 's2-ex3' }),
        (err: unknown) => err instanceof AssessmentError && err.code === 'MOCK_SESSION_ALREADY_SUBMITTED'
      );

      const totalAttempts = await db
        .select()
        .from(quizAttempts)
        .where(eq(quizAttempts.profileUid, owner.uid));
      assert.equal(totalAttempts.length, 1, 'Mock exam session must produce strictly 1 quiz_attempts row');

      const gradesInDb = await db
        .select()
        .from(mockExamGrades)
        .where(eq(mockExamGrades.sessionId, session.id));
      assert.equal(gradesInDb.length, 2);

      return 'Ownership (403), sujet enforcement, post-grade sujet lock, exact 8.25/20 server total & single-shot replay verified';
    });

    // 5. Exam, linked PDF document & lesson publication rules enforced server-side
    await runTest('5. Draft/archived exams, unpublished exam PDFs & unpublished lessons blocked for students', async () => {
      const student = await createEphemeralStudent('pub-rules');
      const admin = await createEphemeralAdmin('pub-admin');

      const [draftExam] = await db
        .insert(exams)
        .values({
          slug: `draft-exam-${crypto.randomUUID().slice(0, 8)}`,
          title: 'Draft Secret BAC Exam 2026',
          arabicTitle: 'موضوع سري',
          program: 'BAC',
          year: 2026,
          subjectId: await getAnySubjectId(),
          durationMinutes: 210,
          verificationStatus: 'VERIFIED',
          publicationStatus: 'DRAFT',
        })
        .returning();
      createdExamIds.push(draftExam.id);

      // Student blocked from viewing or interacting with DRAFT exam
      const studentDetail = await getExamDetailAndTrackView(student.uid, String(draftExam.id));
      assert.equal(studentDetail, null, 'Student must not access DRAFT exam detail');
      assert.equal(await toggleExamFavorite(student.uid, draftExam.id), null, 'Favorite must reject DRAFT exam');
      assert.equal(await toggleExamBookmark(student.uid, draftExam.id), null, 'Bookmark must reject DRAFT exam');
      assert.equal(await toggleExamMastered(student.uid, draftExam.id), null, 'Mastered must reject DRAFT exam');

      // Admin CAN view DRAFT exam
      const adminDetail = await getExamDetailAndTrackView(admin.uid, String(draftExam.id), {
        isAdmin: true,
      });
      assert.ok(adminDetail && adminDetail.exam.id === draftExam.id, 'Admin must be able to preview DRAFT exam');

      // Upload PDF linked ONLY to this DRAFT exam -> student blocked, admin allowed
      const uploadRes = await uploadAndLinkExamPdf({
        examId: draftExam.id,
        target: 'ORIGINAL_EXAM',
        fileBase64: buildMinimalValidPdf('draft-exam-doc').toString('base64'),
        originalFilename: 'draft-bac-2026.pdf',
        actorUid: admin.uid,
      });
      createdDocumentIds.push(uploadRes.document.id);
      createdDiskFiles.push(uploadRes.document.storageKey);

      await assert.rejects(
        getDocumentBinaryForUser(uploadRes.document.id, student),
        /Forbidden/i,
        'Student must receive Forbidden error for PDF linked exclusively to DRAFT exam'
      );

      const adminDoc = await getDocumentBinaryForUser(uploadRes.document.id, admin);
      assert.ok(adminDoc && adminDoc.buffer.length > 0, 'Admin must be able to download DRAFT exam PDF');

      // Unpublished lesson rejected by updateLessonProgress
      const [existingCourse] = await db.select({ id: courses.id }).from(courses).limit(1);
      if (existingCourse) {
        const [draftLesson] = await db
          .insert(lessons)
          .values({
            courseId: existingCourse.id,
            title: 'Unpublished Draft Lesson',
            arabicTitle: 'درس مسودة',
            estimatedMinutes: 20,
            sortOrder: 999,
            isPublished: false,
          })
          .returning();
        createdLessonIds.push(draftLesson.id);

        const draftLessonRes = await updateLessonProgress({
          uid: student.uid,
          lessonId: draftLesson.id,
          status: 'COMPLETED',
          studyMinutesDelta: 20,
        });
        assert.equal(draftLessonRes, null, 'Unpublished lesson progress update must fail closed with null');

        const progRows = await db
          .select()
          .from(studentProgress)
          .where(
            and(
              eq(studentProgress.profileUid, student.uid),
              eq(studentProgress.lessonId, draftLesson.id)
            )
          );
        assert.equal(progRows.length, 0, 'No student_progress row may be created for unpublished lesson');
      }

      return 'DRAFT exam detail/favorite/bookmark/mastered, DRAFT exam PDF download & unpublished lesson progress all blocked for students';
    });

    // 6. Fabricated progress prevention, manual log isolation & concurrent idempotent submissions
    await runTest('6. Manual logs isolated from graded analytics/leaderboard, daily cap & single-record concurrency', async () => {
      const student = await createEphemeralStudent('prog-sec');

      // Log 2 manual exercises via studyGoalService -> must NOT create quiz_attempts or inflate analytics
      await persistStudyGoalProgress({
        uid: student.uid,
        activityType: 'EXERCISE',
        durationMinutes: 15,
        label: 'Self-reported drill 1',
      });
      await persistStudyGoalProgress({
        uid: student.uid,
        activityType: 'EXERCISE',
        durationMinutes: 20,
        label: 'Self-reported drill 2',
      });

      const attemptsAfterManual = await db
        .select()
        .from(quizAttempts)
        .where(eq(quizAttempts.profileUid, student.uid));
      assert.equal(
        attemptsAfterManual.length,
        0,
        'Manual dashboard EXERCISE logs must NEVER insert rows into quiz_attempts'
      );

      // Analytics should report 0 completed graded attempts and not treat manual entries as graded accuracy
      const analytics = await getStudentProgressAnalytics(student, 'year');
      assert.equal(analytics.summary.totalAttempts, 0, 'Analytics must not count manual logs as graded attempts');

      // Leaderboard should not count manual logs as graded quiz accuracy
      const lb = await getWeeklyTopStudentsLeaderboard({ uid: student.uid });
      const selfEntry =
        lb.currentUserEntry ?? lb.topEntries.find((e) => e.isCurrentUser) ?? null;
      if (selfEntry) {
        assert.equal(selfEntry.weeklyQuizzesCount, 0, 'Leaderboard must not inflate quiz counts from manual logs');
      }

      // Daily manual study minute cap (720 min/day across max-120m entries) enforced
      // Student already logged 15 + 20 = 35m; adding 5 x 120m brings total to 635m, then +120m = 755m > 720m -> rejected
      for (let i = 0; i < 5; i++) {
        await persistStudyGoalProgress({
          uid: student.uid,
          activityType: 'STUDY_SESSION',
          durationMinutes: 120,
          label: `Valid study block ${i + 1}`,
        });
      }
      await assert.rejects(
        persistStudyGoalProgress({
          uid: student.uid,
          activityType: 'STUDY_SESSION',
          durationMinutes: 120,
          label: 'Over daily cap session',
        }),
        (err: unknown) =>
          err instanceof AssessmentError && err.code === 'DAILY_MANUAL_STUDY_LIMIT_EXCEEDED'
      );

      // Concurrent duplicate practice submissions with same Idempotency-Key record strictly once
      const [pubEx1] = await db
        .insert(exercises)
        .values({
          subjectId,
          exerciseType: 'MCQ',
          difficulty: 'MEDIUM',
          sourceTag: 'CONC-IDEM-1',
          promptText: '1 + 1 = ?',
          formulaLatex: '1 + 1',
          optionsJson: [
            { label: 'A', text: '2' },
            { label: 'B', text: '3' },
          ],
          correctAnswer: 'A',
          explanationJson: { summary: '2' },
          trapTip: '',
          points: 2,
          isPublished: true,
        })
        .returning();
      const [pubEx2] = await db
        .insert(exercises)
        .values({
          subjectId,
          exerciseType: 'MCQ',
          difficulty: 'MEDIUM',
          sourceTag: 'CONC-IDEM-2',
          promptText: '2 + 2 = ?',
          formulaLatex: '2 + 2',
          optionsJson: [
            { label: 'A', text: '4' },
            { label: 'B', text: '5' },
          ],
          correctAnswer: 'A',
          explanationJson: { summary: '4' },
          trapTip: '',
          points: 2,
          isPublished: true,
        })
        .returning();
      createdExerciseIds.push(pubEx1.id, pubEx2.id);

      const sharedKey = `prac-burst-${crypto.randomUUID()}`;
      const burst = await Promise.all(
        Array.from({ length: 6 }, () =>
          gradeAndPersistExerciseAnswer({
            uid: student.uid,
            exerciseId: pubEx1.id,
            submittedAnswer: 'A',
            timeSpentSeconds: 30,
            idempotencyKey: sharedKey,
          })
        )
      );
      const uniqueIds = new Set(burst.map((r) => r?.attemptId));
      assert.equal(uniqueIds.size, 1, '6x concurrent submissions with same idempotencyKey must create exactly 1 attempt');

      // Reusing same key for a DIFFERENT exercise must throw 409 IDEMPOTENCY_KEY_CONFLICT
      await assert.rejects(
        findPracticeAttemptByIdempotencyKey({
          uid: student.uid,
          exerciseId: pubEx2.id,
          idempotencyKey: sharedKey,
        }),
        (err: unknown) => err instanceof AssessmentError && err.statusCode === 409
      );
      await assert.rejects(
        gradeAndPersistExerciseAnswer({
          uid: student.uid,
          exerciseId: pubEx2.id,
          submittedAnswer: 'A',
          timeSpentSeconds: 30,
          idempotencyKey: sharedKey,
        }),
        (err: unknown) => err instanceof AssessmentError && err.statusCode === 409
      );

      return 'Manual logs isolated from quiz_attempts/analytics/leaderboard, 720m daily cap enforced, 6x burst deduplicated & cross-exercise key conflict rejected';
    });
  } finally {
    // Cleanup ephemeral records ONLY — never touch real user data
    try {
      if (createdProfileUids.length > 0) {
        await db.delete(auditLogs).where(inArray(auditLogs.actorUid, createdProfileUids));
        await db.delete(mockExamGrades).where(inArray(mockExamGrades.profileUid, createdProfileUids));
        await db.delete(mockExamSessions).where(inArray(mockExamSessions.profileUid, createdProfileUids));
        await db.delete(studentProgress).where(inArray(studentProgress.profileUid, createdProfileUids));
        const userAttempts = await db
          .select({ id: quizAttempts.id })
          .from(quizAttempts)
          .where(inArray(quizAttempts.profileUid, createdProfileUids));
        if (userAttempts.length > 0) {
          await db
            .delete(quizAnswers)
            .where(inArray(quizAnswers.attemptId, userAttempts.map((a) => a.id)));
        }
        await db.delete(quizAttempts).where(inArray(quizAttempts.profileUid, createdProfileUids));
      }
      if (createdExamIds.length > 0) {
        await db.delete(examSolutions).where(inArray(examSolutions.examId, createdExamIds));
        await db.delete(exams).where(inArray(exams.id, createdExamIds));
      }
      if (createdDocumentIds.length > 0) {
        await db.delete(documents).where(inArray(documents.id, createdDocumentIds));
      }
      if (createdExerciseIds.length > 0) {
        await db.delete(quizAnswers).where(inArray(quizAnswers.exerciseId, createdExerciseIds));
        await db.delete(exercises).where(inArray(exercises.id, createdExerciseIds));
      }
      if (createdLessonIds.length > 0) {
        await db.delete(lessons).where(inArray(lessons.id, createdLessonIds));
      }
      if (createdProfileUids.length > 0) {
        await db.delete(profiles).where(inArray(profiles.uid, createdProfileUids));
      }
      for (const relPath of createdDiskFiles) {
        const full = `${getDocumentStorageRoot()}/${relPath}`;
        if (fs.existsSync(full)) {
          fs.unlinkSync(full);
        }
      }
    } catch (cleanupErr) {
      console.error('Cleanup warning:', cleanupErr);
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\n=== SUMMARY: ${passedCount}/${results.length} passed ===`);
  if (passedCount !== results.length) {
    process.exit(1);
  }
  await db.execute(sql`SELECT 1`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});
