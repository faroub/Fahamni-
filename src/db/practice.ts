import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  exercises,
  mockExamGrades,
  mockExamSessions,
  quizAnswers,
  quizAttempts,
  quizzes,
  studentProgress,
  subjects,
} from './schema.ts';
import { recordAuditLog } from './users.ts';
import {
  AssessmentError,
  MOCK_SUJET_TOTAL_MAX_SCORE,
  assertValidQuarterPointScore,
  findMockSujetExercise,
  getSujetExercises,
} from '../services/gradingValidation.ts';
import {
  durationSecondsToRecordedMinutes,
  recordLearningActivityEventInTx,
  resolveCanonicalSubject,
} from '../services/learningAnalyticsService.ts';

export { AssessmentError };

export interface PublicExerciseItem {
  id: number;
  subjectId: number | null;
  subjectName: string;
  subjectArabicName: string;
  exerciseType: 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING';
  difficulty: string;
  sourceTag: string;
  promptText: string;
  formulaLatex: string;
  options: { label: string; text: string; latex?: string }[];
  points: number;
}

function toPublicExerciseItem(
  exercise: typeof exercises.$inferSelect,
  subjectName: string | null,
  subjectArabicName: string | null
): PublicExerciseItem {
  return {
    id: exercise.id,
    subjectId: exercise.subjectId,
    subjectName: subjectName ?? 'Mathématiques',
    subjectArabicName: subjectArabicName ?? '',
    exerciseType:
      exercise.exerciseType === 'TRUE_FALSE' || exercise.exerciseType === 'PROBLEM_SOLVING'
        ? exercise.exerciseType
        : 'MCQ',
    difficulty: exercise.difficulty,
    sourceTag: exercise.sourceTag,
    promptText: exercise.promptText,
    formulaLatex: exercise.formulaLatex,
    options: Array.isArray(exercise.optionsJson) ? exercise.optionsJson : [],
    points: exercise.points,
  };
}

export async function listPracticeExercises(filters?: {
  type?: string;
  subjectId?: number;
}) {
  try {
    const conditions = [eq(exercises.isPublished, true)];
    if (
      filters?.type &&
      (filters.type === 'MCQ' ||
        filters.type === 'TRUE_FALSE' ||
        filters.type === 'PROBLEM_SOLVING')
    ) {
      conditions.push(eq(exercises.exerciseType, filters.type));
    }
    if (filters?.subjectId) {
      conditions.push(eq(exercises.subjectId, filters.subjectId));
    }

    const [rows, publishedIdsRows, quizRows] = await Promise.all([
      db
        .select({
          exercise: exercises,
          subjectName: subjects.name,
          subjectArabicName: subjects.arabicName,
        })
        .from(exercises)
        .leftJoin(subjects, eq(exercises.subjectId, subjects.id))
        .where(and(...conditions))
        .orderBy(asc(exercises.id)),
      db
        .select({ id: exercises.id })
        .from(exercises)
        .where(eq(exercises.isPublished, true)),
      db.select().from(quizzes).where(eq(quizzes.isPublished, true)).orderBy(asc(quizzes.id)),
    ]);

    const publishedIdSet = new Set(publishedIdsRows.map((r) => r.id));
    const items: PublicExerciseItem[] = rows.map((r) =>
      toPublicExerciseItem(r.exercise, r.subjectName, r.subjectArabicName)
    );

    // Strip any references to unpublished exercises from published quizzes
    const safeQuizzes = quizRows.map((q) => ({
      ...q,
      questionIdsJson: Array.isArray(q.questionIdsJson)
        ? q.questionIdsJson.filter((id) => publishedIdSet.has(id))
        : [],
    }));

    return { exercises: items, quizzes: safeQuizzes };
  } catch (error) {
    logger.error('db_error', { operation: 'listPracticeExercises', error });
    throw new Error('Unable to load practice exercises.', { cause: error });
  }
}

export async function listStudentAttempts(uid: string, limit = 15) {
  try {
    const rows = await db
      .select()
      .from(quizAttempts)
      .where(eq(quizAttempts.profileUid, uid))
      .orderBy(desc(quizAttempts.completedAt))
      .limit(limit);

    return rows;
  } catch (error) {
    logger.error('db_error', { operation: 'listStudentAttempts', error });
    throw new Error('Unable to load attempt history.', { cause: error });
  }
}

/**
 * Student-safe single exercise lookup: enforces `is_published = true` and NEVER
 * exposes `correctAnswer`, `explanationJson`, or `trapTip` before submission.
 */
export async function getPublicExerciseById(exerciseId: number): Promise<PublicExerciseItem | null> {
  if (!Number.isInteger(exerciseId) || exerciseId <= 0) {
    return null;
  }
  try {
    const rows = await db
      .select({
        exercise: exercises,
        subjectName: subjects.name,
        subjectArabicName: subjects.arabicName,
      })
      .from(exercises)
      .leftJoin(subjects, eq(exercises.subjectId, subjects.id))
      .where(and(eq(exercises.id, exerciseId), eq(exercises.isPublished, true)))
      .limit(1);

    if (rows.length === 0) return null;
    return toPublicExerciseItem(rows[0].exercise, rows[0].subjectName, rows[0].subjectArabicName);
  } catch (error) {
    logger.error('db_error', { operation: 'getPublicExerciseById', error });
    throw new Error('Unable to load exercise.', { cause: error });
  }
}

/**
 * Internal server-side exercise retrieval used for authoritative grading.
 * Defaults strictly to `includeUnpublished: false` (fail-closed) so student-facing
 * callers can NEVER retrieve or grade against unpublished exercises.
 */
export async function getExerciseById(
  exerciseId: number,
  options?: { includeUnpublished?: boolean }
) {
  if (!Number.isInteger(exerciseId) || exerciseId <= 0) {
    return null;
  }
  const includeUnpublished = options?.includeUnpublished === true;
  try {
    const whereClause = includeUnpublished
      ? eq(exercises.id, exerciseId)
      : and(eq(exercises.id, exerciseId), eq(exercises.isPublished, true));

    const rows = await db
      .select({
        exercise: exercises,
        subjectName: subjects.name,
      })
      .from(exercises)
      .leftJoin(subjects, eq(exercises.subjectId, subjects.id))
      .where(whereClause)
      .limit(1);

    return rows[0] ?? null;
  } catch (error) {
    logger.error('db_error', { operation: 'getExerciseById', error });
    throw new Error('Unable to load exercise.', { cause: error });
  }
}

export interface PracticeSubmissionOutcome {
  attemptId: number;
  exerciseId: number;
  exerciseType: string;
  isCorrect: boolean;
  earnedPoints: number;
  maxPoints: number;
  accuracyPercent: number;
  correctAnswer: string;
  explanation: Record<string, unknown>;
  trapTip: string;
  aiFeedback: string | null;
  idempotentReplay: boolean;
}

/**
 * Looks up an already-persisted practice attempt by (uid, idempotencyKey) so retries
 * return the original outcome immediately without re-invoking AI grading or double-recording.
 * Rejects key reuse across different exercises with 409 IDEMPOTENCY_KEY_CONFLICT.
 */
export async function findPracticeAttemptByIdempotencyKey(params: {
  uid: string;
  exerciseId: number;
  idempotencyKey?: string | null;
}): Promise<PracticeSubmissionOutcome | null> {
  const cleanKey = params.idempotencyKey?.trim().slice(0, 128) || null;
  if (!cleanKey) return null;

  const [existingAttempt] = await db
    .select()
    .from(quizAttempts)
    .where(
      and(eq(quizAttempts.profileUid, params.uid), eq(quizAttempts.idempotencyKey, cleanKey))
    )
    .limit(1);

  if (!existingAttempt) return null;

  const [existingAnswer] = await db
    .select()
    .from(quizAnswers)
    .where(eq(quizAnswers.attemptId, existingAttempt.id))
    .limit(1);

  if (existingAnswer?.exerciseId && existingAnswer.exerciseId !== params.exerciseId) {
    throw new AssessmentError(
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
      'Idempotency key was already used for a different exercise submission.'
    );
  }

  const exRow = await getExerciseById(params.exerciseId);
  if (!exRow) return null;

  return {
    attemptId: existingAttempt.id,
    exerciseId: exRow.exercise.id,
    exerciseType: exRow.exercise.exerciseType,
    isCorrect: existingAnswer?.isCorrect ?? existingAttempt.accuracyPercent >= 60,
    earnedPoints: existingAttempt.score,
    maxPoints: existingAttempt.maxScore,
    accuracyPercent: existingAttempt.accuracyPercent,
    correctAnswer: exRow.exercise.correctAnswer,
    explanation: exRow.exercise.explanationJson,
    trapTip: exRow.exercise.trapTip,
    aiFeedback: existingAnswer?.aiFeedback || null,
    idempotentReplay: true,
  };
}

/**
 * Atomically persists a published exercise attempt, its companion `quiz_answers` row,
 * and the subject-level `student_progress` upsert inside a single short PostgreSQL
 * transaction.
 *
 * Security invariants enforced:
 * - Rejects unpublished exercises inside the transaction and audits unauthorized attempts.
 * - Serializes concurrent retries on the same (uid, idempotencyKey) via advisory lock.
 * - Validates AI grading scores strictly against the exercise maximum, 2-decimal precision,
 *   and 0.25-pt ONEC increments (never silently clamping out-of-range scores).
 */
export async function gradeAndPersistExerciseAnswer(
  params: {
    uid: string;
    exerciseId: number;
    submittedAnswer: string;
    timeSpentSeconds: number;
    aiGradedScore?: number;
    aiFeedback?: string;
    idempotencyKey?: string | null;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void>; signal?: AbortSignal }
): Promise<PracticeSubmissionOutcome | null> {
  const throwIfAborted = () => {
    if (internalOptions?.signal?.aborted) {
      const reason = internalOptions.signal.reason;
      throw reason instanceof Error
        ? reason
        : new AssessmentError(
            499,
            'PERSISTENCE_CANCELLED',
            'Practice grading persistence was cancelled before completion.'
          );
    }
  };
  throwIfAborted();

  const cleanIdempotencyKey = params.idempotencyKey?.trim().slice(0, 128) || null;
  const trimmedAnswer = String(params.submittedAnswer ?? '').trim();
  if (!trimmedAnswer) {
    throw new AssessmentError(400, 'EMPTY_ANSWER', 'An answer must be submitted before grading.');
  }

  const unauthorizedAuditState: { exerciseId: number | null } = { exerciseId: null };

  try {
    return await db.transaction(async (tx) => {
      throwIfAborted();
      // Serialize concurrent submissions sharing the same (uid, idempotencyKey)
      if (cleanIdempotencyKey) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`${params.uid}:practice:${cleanIdempotencyKey}`}))`
        );
        throwIfAborted();
      }

      const exerciseRows = await tx
        .select({
          exercise: exercises,
          subjectName: subjects.name,
        })
        .from(exercises)
        .leftJoin(subjects, eq(exercises.subjectId, subjects.id))
        .where(eq(exercises.id, params.exerciseId))
        .limit(1);

      const row = exerciseRows[0];
      if (!row) {
        return null;
      }

      const ex = row.exercise;
      if (!ex.isPublished) {
        unauthorizedAuditState.exerciseId = ex.id;
        return null;
      }

      const subjectName = row.subjectName ?? 'Mathématiques';

      // Idempotency replay check scoped to (profile_uid, idempotency_key)
      if (cleanIdempotencyKey) {
        const [existingAttempt] = await tx
          .select()
          .from(quizAttempts)
          .where(
            and(
              eq(quizAttempts.profileUid, params.uid),
              eq(quizAttempts.idempotencyKey, cleanIdempotencyKey)
            )
          )
          .limit(1);

        if (existingAttempt) {
          const [existingAnswer] = await tx
            .select()
            .from(quizAnswers)
            .where(eq(quizAnswers.attemptId, existingAttempt.id))
            .limit(1);

          if (existingAnswer?.exerciseId && existingAnswer.exerciseId !== ex.id) {
            throw new AssessmentError(
              409,
              'IDEMPOTENCY_KEY_CONFLICT',
              'Idempotency key was already used for a different exercise submission.'
            );
          }

          return {
            attemptId: existingAttempt.id,
            exerciseId: ex.id,
            exerciseType: ex.exerciseType,
            isCorrect: existingAnswer?.isCorrect ?? existingAttempt.accuracyPercent >= 60,
            earnedPoints: existingAttempt.score,
            maxPoints: existingAttempt.maxScore,
            accuracyPercent: existingAttempt.accuracyPercent,
            correctAnswer: ex.correctAnswer,
            explanation: ex.explanationJson,
            trapTip: ex.trapTip,
            aiFeedback: existingAnswer?.aiFeedback || null,
            idempotentReplay: true,
          };
        }
      }

      const actualMaxPoints = Number(ex.points);
      if (!Number.isFinite(actualMaxPoints) || actualMaxPoints <= 0) {
        throw new AssessmentError(
          500,
          'INVALID_EXERCISE_MAX_SCORE',
          'Exercise maximum points configuration is invalid.'
        );
      }

      let isCorrect = false;
      let earnedPoints = 0;

      if (ex.exerciseType === 'PROBLEM_SOLVING') {
        // Strictly validate AI-graded score against actual exercise maximum & 0.25-pt increments
        earnedPoints = assertValidQuarterPointScore(
          params.aiGradedScore,
          actualMaxPoints,
          'aiGradedScore'
        );
        isCorrect = earnedPoints >= actualMaxPoints * 0.6;
      } else {
        // Deterministic server-side grading for MCQ and TRUE_FALSE (never trusts AI score)
        isCorrect =
          trimmedAnswer.toUpperCase() === ex.correctAnswer.trim().toUpperCase();
        earnedPoints = isCorrect ? actualMaxPoints : 0;
      }

      const accuracyPercent = Math.max(
        0,
        Math.min(100, Math.round((earnedPoints / actualMaxPoints) * 100))
      );
      const weakTopics = isCorrect ? [] : [ex.sourceTag];
      const safeDuration = Math.max(
        1,
        Math.min(7200, Math.round(Number(params.timeSpentSeconds) || 30))
      );
      const now = new Date();

      const [attempt] = await tx
        .insert(quizAttempts)
        .values({
          profileUid: params.uid,
          subjectName,
          attemptType: ex.exerciseType,
          score: earnedPoints,
          maxScore: actualMaxPoints,
          accuracyPercent,
          durationSeconds: safeDuration,
          weakTopicsJson: weakTopics,
          idempotencyKey: cleanIdempotencyKey,
        })
        .returning();

      await tx.insert(quizAnswers).values({
        attemptId: attempt.id,
        exerciseId: ex.id,
        selectedAnswer: trimmedAnswer.slice(0, 2000),
        isCorrect,
        timeSpentSeconds: safeDuration,
        aiFeedback: ex.exerciseType === 'PROBLEM_SOLVING' ? (params.aiFeedback ?? '').slice(0, 3000) : '',
      });

      // Atomic UPSERT into subject-level student_progress cache (derived subject summary;
      // NOT counted as study time in learningAnalyticsService to eliminate 2x double-counting)
      const addedMinutes = durationSecondsToRecordedMinutes(safeDuration);
      if (ex.subjectId) {
        const initialMastery = isCorrect ? 65 : 35;
        await tx
          .insert(studentProgress)
          .values({
            profileUid: params.uid,
            subjectId: ex.subjectId,
            examId: null,
            lessonId: null,
            masteryPercent: initialMastery,
            studyMinutes: addedMinutes,
            status: 'IN_PROGRESS',
            weakTopicTag: isCorrect ? '' : ex.sourceTag,
            lastAccessedAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [studentProgress.profileUid, studentProgress.subjectId],
            targetWhere: sql`${studentProgress.subjectId} IS NOT NULL AND ${studentProgress.examId} IS NULL AND ${studentProgress.lessonId} IS NULL`,
            set: {
              masteryPercent: isCorrect
                ? sql`LEAST(100, GREATEST(${studentProgress.masteryPercent} + 4, 45))`
                : sql`GREATEST(20, ${studentProgress.masteryPercent} - 2)`,
              studyMinutes: sql`${studentProgress.studyMinutes} + ${addedMinutes}`,
              status: isCorrect
                ? sql`CASE WHEN LEAST(100, GREATEST(${studentProgress.masteryPercent} + 4, 45)) >= 85 THEN 'MASTERED' ELSE 'IN_PROGRESS' END`
                : sql`CASE WHEN GREATEST(20, ${studentProgress.masteryPercent} - 2) >= 85 THEN 'MASTERED' ELSE 'IN_PROGRESS' END`,
              weakTopicTag: isCorrect ? sql`${studentProgress.weakTopicTag}` : ex.sourceTag,
              lastAccessedAt: now,
              updatedAt: now,
            },
          });
      }

      // Single-source-of-truth timestamped study activity event (idempotent per attempt)
      await recordLearningActivityEventInTx(tx, {
        profileUid: params.uid,
        activityType: 'EXERCISE_ATTEMPT',
        sourceTable: 'quiz_attempts',
        sourceId: attempt.id,
        subjectId: ex.subjectId ?? null,
        durationMinutes: addedMinutes,
        exerciseCountDelta: 1,
        label: subjectName,
        idempotencyKey: `attempt:${attempt.id}`,
        occurredAt: now,
      });

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }
      throwIfAborted();

      return {
        attemptId: attempt.id,
        exerciseId: ex.id,
        exerciseType: ex.exerciseType,
        isCorrect,
        earnedPoints,
        maxPoints: actualMaxPoints,
        accuracyPercent,
        correctAnswer: ex.correctAnswer,
        explanation: ex.explanationJson,
        trapTip: ex.trapTip,
        aiFeedback: ex.exerciseType === 'PROBLEM_SOLVING' ? (params.aiFeedback ?? null) : null,
        idempotentReplay: false,
      };
    });
  } catch (error) {
    if (error instanceof AssessmentError) {
      throw error;
    }
    if (internalOptions?.signal?.aborted && error === internalOptions.signal.reason) {
      throw error;
    }
    logger.error('db_error', { operation: 'gradeAndPersistExerciseAnswer', error });
    throw new Error('Unable to record practice answer.', { cause: error });
  } finally {
    if (unauthorizedAuditState.exerciseId !== null) {
      await recordAuditLog({
        actorUid: params.uid,
        action: 'UNAUTHORIZED_UNPUBLISHED_EXERCISE_ACCESS',
        entityType: 'exercise',
        entityId: String(unauthorizedAuditState.exerciseId),
        metadata: { route: '/api/practice/submit-answer' },
      });
    }
  }
}

// ============================================================================
// SERVER-AUTHORITATIVE MOCK EXAMINATION SESSIONS & VERIFIED SCORING
// ============================================================================

export async function createMockExamSession(params: {
  uid: string;
  sujetNumber: 1 | 2;
  subjectName: string;
  wilayaLabel: string;
  plannedDurationSeconds: number;
}) {
  const sujetNumber: 1 | 2 = params.sujetNumber === 2 ? 2 : 1;
  const safeDuration = Math.max(300, Math.min(18000, Math.round(params.plannedDurationSeconds)));
  const cleanSubject = params.subjectName.trim().slice(0, 120);
  const cleanWilaya = params.wilayaLabel.trim().slice(0, 120) || 'Alger';

  if (!cleanSubject) {
    throw new AssessmentError(400, 'INVALID_SUBJECT', 'A valid exam subject is required.');
  }

  try {
    const [session] = await db
      .insert(mockExamSessions)
      .values({
        profileUid: params.uid,
        sujetNumber,
        subjectName: cleanSubject,
        wilayaLabel: cleanWilaya,
        plannedDurationSeconds: safeDuration,
        maxScore: MOCK_SUJET_TOTAL_MAX_SCORE,
        status: 'IN_PROGRESS',
      })
      .returning();

    return session;
  } catch (error) {
    logger.error('db_error', { operation: 'createMockExamSession', error });
    throw new Error('Unable to start mock examination session.', { cause: error });
  }
}

export async function updateMockExamSessionSujet(params: {
  uid: string;
  sessionId: number;
  sujetNumber: 1 | 2;
}) {
  try {
    return await db.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(mockExamSessions)
        .where(eq(mockExamSessions.id, params.sessionId))
        .for('update');

      if (!session) {
        throw new AssessmentError(404, 'MOCK_SESSION_NOT_FOUND', 'Mock examination session not found.');
      }
      if (session.profileUid !== params.uid) {
        throw new AssessmentError(
          403,
          'MOCK_SESSION_FORBIDDEN',
          'You do not have permission to modify this mock examination session.'
        );
      }
      if (session.status !== 'IN_PROGRESS') {
        throw new AssessmentError(
          409,
          'MOCK_SESSION_ALREADY_SUBMITTED',
          'Cannot change subject choice after the mock exam has been submitted.'
        );
      }

      if (session.sujetNumber === params.sujetNumber) {
        return session;
      }

      const existingGrades = await tx
        .select({ id: mockExamGrades.id })
        .from(mockExamGrades)
        .where(eq(mockExamGrades.sessionId, params.sessionId))
        .limit(1);

      if (existingGrades.length > 0) {
        throw new AssessmentError(
          409,
          'MOCK_SESSION_LOCKED_AFTER_GRADING',
          'Cannot switch between Sujet 1 and Sujet 2 after an exercise has already been graded.'
        );
      }

      const [updated] = await tx
        .update(mockExamSessions)
        .set({ sujetNumber: params.sujetNumber })
        .where(eq(mockExamSessions.id, params.sessionId))
        .returning();

      return updated;
    });
  } catch (error) {
    if (error instanceof AssessmentError) {
      throw error;
    }
    logger.error('db_error', { operation: 'updateMockExamSessionSujet', error });
    throw new Error('Unable to update mock examination subject selection.', { cause: error });
  }
}

export const MOCK_EXAM_GRACE_PERIOD_SECONDS = 300; // 5 minutes grace period

export async function getMockExamSessionState(params: { uid: string; sessionId: number }) {
  const [session] = await db
    .select()
    .from(mockExamSessions)
    .where(eq(mockExamSessions.id, params.sessionId))
    .limit(1);

  if (!session) {
    throw new AssessmentError(404, 'MOCK_SESSION_NOT_FOUND', 'Mock examination session not found.');
  }
  if (session.profileUid !== params.uid) {
    throw new AssessmentError(
      403,
      'MOCK_SESSION_FORBIDDEN',
      'You do not have permission to view this mock examination session.'
    );
  }

  const startedAtMs = session.startedAt ? new Date(session.startedAt).getTime() : Date.now();
  const deadlineMs = startedAtMs + (session.plannedDurationSeconds + MOCK_EXAM_GRACE_PERIOD_SECONDS) * 1000;
  const nowMs = Date.now();
  const isExpired = nowMs > deadlineMs;

  const remainingSeconds = isExpired ? 0 : Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));

  const existingGrades = await db
    .select({ id: mockExamGrades.id })
    .from(mockExamGrades)
    .where(eq(mockExamGrades.sessionId, params.sessionId))
    .limit(1);

  const isLocked = existingGrades.length > 0;

  return {
    sessionId: session.id,
    profileUid: session.profileUid,
    sujetNumber: session.sujetNumber as 1 | 2,
    subjectName: session.subjectName,
    wilayaLabel: session.wilayaLabel,
    plannedDurationSeconds: session.plannedDurationSeconds,
    startedAt: session.startedAt.toISOString(),
    deadlineAt: new Date(deadlineMs).toISOString(),
    remainingSeconds,
    isExpired,
    isLocked,
    status: isExpired && session.status === 'IN_PROGRESS' ? 'EXPIRED' : session.status,
  };
}

/**
 * Verifies ownership, active status, and sujet membership BEFORE running Gemini AI grading.
 */
export async function verifyMockExamSessionForGrading(params: {
  uid: string;
  sessionId: number;
  exerciseId: string;
}) {
  const [session] = await db
    .select()
    .from(mockExamSessions)
    .where(eq(mockExamSessions.id, params.sessionId))
    .limit(1);

  if (!session) {
    throw new AssessmentError(404, 'MOCK_SESSION_NOT_FOUND', 'Mock examination session not found.');
  }
  if (session.profileUid !== params.uid) {
    await recordAuditLog({
      actorUid: params.uid,
      action: 'UNAUTHORIZED_MOCK_SESSION_ACCESS',
      entityType: 'mock_exam_session',
      entityId: String(params.sessionId),
      metadata: { ownerUid: session.profileUid, exerciseId: params.exerciseId },
    });
    throw new AssessmentError(
      403,
      'MOCK_SESSION_FORBIDDEN',
      'You do not have permission to grade exercises for this mock examination session.'
    );
  }
  if (session.status !== 'IN_PROGRESS') {
    throw new AssessmentError(
      409,
      'MOCK_SESSION_ALREADY_SUBMITTED',
      'This mock examination session has already been submitted and can no longer be graded.'
    );
  }

  // Server-side Deadline Enforcement
  const startedAtMs = session.startedAt ? new Date(session.startedAt).getTime() : Date.now();
  const deadlineMs = startedAtMs + (session.plannedDurationSeconds + MOCK_EXAM_GRACE_PERIOD_SECONDS) * 1000;
  if (Date.now() > deadlineMs) {
    await db
      .update(mockExamSessions)
      .set({ status: 'EXPIRED' })
      .where(eq(mockExamSessions.id, params.sessionId));
    throw new AssessmentError(
      400,
      'EXAM_SESSION_EXPIRED',
      'Mock exam time limit has expired. No further exercise grading is permitted.'
    );
  }

  const sujetNum: 1 | 2 = session.sujetNumber === 2 ? 2 : 1;
  const meta = findMockSujetExercise(sujetNum, params.exerciseId);
  if (!meta) {
    throw new AssessmentError(
      400,
      'EXERCISE_NOT_IN_SUJET',
      `Exercise "${params.exerciseId}" does not belong to Sujet ${sujetNum} of this mock examination.`
    );
  }

  return { session, exerciseMeta: meta };
}

/**
 * Persists a server-validated AI grade for one exercise inside an active mock exam session.
 * Upserts on (session_id, exercise_id) so re-grading an exercise updates its verified score
 * instead of double-counting points.
 */
export async function upsertMockExamSessionGrade(
  params: {
    uid: string;
    sessionId: number;
    exerciseId: string;
    score: number;
    maxScore: number;
    criteria: Array<{ label: string; awarded: number; max: number; comment: string }>;
    feedback: string;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void>; signal?: AbortSignal }
) {
  const throwIfAborted = () => {
    if (internalOptions?.signal?.aborted) {
      const reason = internalOptions.signal.reason;
      throw reason instanceof Error
        ? reason
        : new AssessmentError(
            499,
            'PERSISTENCE_CANCELLED',
            'Mock exam grade persistence was cancelled before completion.'
          );
    }
  };
  throwIfAborted();

  try {
    return await db.transaction(async (tx) => {
      throwIfAborted();
      const [session] = await tx
        .select()
        .from(mockExamSessions)
        .where(eq(mockExamSessions.id, params.sessionId))
        .for('update');
      throwIfAborted();

      if (!session) {
        throw new AssessmentError(404, 'MOCK_SESSION_NOT_FOUND', 'Mock examination session not found.');
      }
      if (session.profileUid !== params.uid) {
        throw new AssessmentError(
          403,
          'MOCK_SESSION_FORBIDDEN',
          'You do not have permission to record grades on this mock examination session.'
        );
      }
      if (session.status !== 'IN_PROGRESS') {
        throw new AssessmentError(
          409,
          'MOCK_SESSION_ALREADY_SUBMITTED',
          'Cannot persist grades to an already submitted mock examination session.'
        );
      }

      const sujetNum: 1 | 2 = session.sujetNumber === 2 ? 2 : 1;
      const meta = findMockSujetExercise(sujetNum, params.exerciseId);
      if (!meta) {
        throw new AssessmentError(
          400,
          'EXERCISE_NOT_IN_SUJET',
          `Exercise "${params.exerciseId}" does not belong to Sujet ${sujetNum}.`
        );
      }

      if (Math.abs(params.maxScore - meta.maxScore) > 1e-6) {
        throw new AssessmentError(
          422,
          'MAX_SCORE_MISMATCH',
          `Grade maxScore (${params.maxScore}) does not match authoritative exercise maximum (${meta.maxScore}).`
        );
      }

      const validatedScore = assertValidQuarterPointScore(
        params.score,
        meta.maxScore,
        `mock_exam_grades(${meta.id})`
      );

      const now = new Date();
      const [gradeRow] = await tx
        .insert(mockExamGrades)
        .values({
          sessionId: params.sessionId,
          profileUid: params.uid,
          exerciseId: meta.id,
          score: validatedScore,
          maxScore: meta.maxScore,
          criteriaJson: params.criteria,
          feedback: params.feedback.slice(0, 3000),
          gradedAt: now,
        })
        .onConflictDoUpdate({
          target: [mockExamGrades.sessionId, mockExamGrades.exerciseId],
          set: {
            score: validatedScore,
            maxScore: meta.maxScore,
            criteriaJson: params.criteria,
            feedback: params.feedback.slice(0, 3000),
            gradedAt: now,
          },
        })
        .returning();

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }
      throwIfAborted();

      return gradeRow;
    });
  } catch (error) {
    if (error instanceof AssessmentError) {
      throw error;
    }
    if (internalOptions?.signal?.aborted && error === internalOptions.signal.reason) {
      throw error;
    }
    logger.error('db_error', { operation: 'upsertMockExamSessionGrade', error });
    throw new Error('Unable to save verified mock exam grade.', { cause: error });
  }
}

/**
 * Atomically finalizes a server-owned mock examination session into a single `quiz_attempts`
 * record and updates subject progress ONLY from server-verified grades and server-measured elapsed
 * duration. Never accepts client-supplied scores, maxScores, or fabricated durations.
 */
export async function recordMockExamAttempt(
  params: {
    uid: string;
    sessionId: number;
    idempotencyKey?: string | null;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
): Promise<{
  attempt: typeof quizAttempts.$inferSelect;
  gradedExercisesCount: number;
  totalExercisesCount: number;
  idempotentReplay: boolean;
}> {
  const cleanIdempotencyKey = params.idempotencyKey?.trim().slice(0, 128) || null;
  const ownershipViolationState: { ownerUid: string | null } = { ownerUid: null };

  try {
    return await db.transaction(async (tx) => {
      // Lock the mock_exam_sessions row to guarantee at-most-once finalization under concurrency
      const [session] = await tx
        .select()
        .from(mockExamSessions)
        .where(eq(mockExamSessions.id, params.sessionId))
        .for('update');

      if (!session) {
        throw new AssessmentError(404, 'MOCK_SESSION_NOT_FOUND', 'Mock examination session not found.');
      }

      if (session.profileUid !== params.uid) {
        ownershipViolationState.ownerUid = session.profileUid;
        throw new AssessmentError(
          403,
          'MOCK_SESSION_FORBIDDEN',
          'You do not have permission to submit this mock examination session.'
        );
      }

      // If already submitted, allow idempotent replay ONLY for the same Idempotency-Key;
      // otherwise reject duplicate submission with 409 so a session is recorded strictly ONCE.
      if (session.status === 'SUBMITTED' && session.attemptId) {
        const [existingAttempt] = await tx
          .select()
          .from(quizAttempts)
          .where(eq(quizAttempts.id, session.attemptId))
          .limit(1);

        if (
          existingAttempt &&
          cleanIdempotencyKey &&
          existingAttempt.idempotencyKey === cleanIdempotencyKey
        ) {
          const grades = await tx
            .select({ id: mockExamGrades.id })
            .from(mockExamGrades)
            .where(eq(mockExamGrades.sessionId, session.id));
          const sujetExercises = getSujetExercises(session.sujetNumber === 2 ? 2 : 1);
          return {
            attempt: existingAttempt,
            gradedExercisesCount: grades.length,
            totalExercisesCount: sujetExercises.length,
            idempotentReplay: true,
          };
        }

        throw new AssessmentError(
          409,
          'MOCK_SESSION_ALREADY_SUBMITTED',
          'This mock examination session has already been submitted and recorded.'
        );
      }

      if (session.status !== 'IN_PROGRESS') {
        throw new AssessmentError(
          409,
          'MOCK_SESSION_NOT_ACTIVE',
          'This mock examination session is no longer active.'
        );
      }

      // Server-side Deadline Enforcement
      const startedAtMs = session.startedAt ? new Date(session.startedAt).getTime() : Date.now();
      const deadlineMs = startedAtMs + (session.plannedDurationSeconds + MOCK_EXAM_GRACE_PERIOD_SECONDS) * 1000;
      if (Date.now() > deadlineMs) {
        await tx
          .update(mockExamSessions)
          .set({ status: 'EXPIRED' })
          .where(eq(mockExamSessions.id, session.id));
        throw new AssessmentError(
          400,
          'EXAM_SESSION_EXPIRED',
          'Mock exam time limit has expired.'
        );
      }

      // Also guard against reusing an idempotencyKey from a different attempt/session
      if (cleanIdempotencyKey) {
        const [keyCollision] = await tx
          .select({ id: quizAttempts.id })
          .from(quizAttempts)
          .where(
            and(
              eq(quizAttempts.profileUid, params.uid),
              eq(quizAttempts.idempotencyKey, cleanIdempotencyKey)
            )
          )
          .limit(1);

        if (keyCollision) {
          throw new AssessmentError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'Idempotency key was already used for a different attempt.'
          );
        }
      }

      const sujetNum: 1 | 2 = session.sujetNumber === 2 ? 2 : 1;
      const sujetExercises = getSujetExercises(sujetNum);
      const gradeRows = await tx
        .select()
        .from(mockExamGrades)
        .where(
          and(
            eq(mockExamGrades.sessionId, session.id),
            eq(mockExamGrades.profileUid, params.uid)
          )
        );

      const gradeByExerciseId = new Map<string, typeof mockExamGrades.$inferSelect>();
      for (const g of gradeRows) {
        gradeByExerciseId.set(g.exerciseId, g);
      }

      // Recompute authoritative total score strictly from server-verified grades
      let rawSum = 0;
      const weakTopics: string[] = [];

      for (const exMeta of sujetExercises) {
        const grade = gradeByExerciseId.get(exMeta.id);
        if (!grade) {
          weakTopics.push(exMeta.title);
          continue;
        }
        const validatedExScore = assertValidQuarterPointScore(
          grade.score,
          exMeta.maxScore,
          `mock_exam_grades(${exMeta.id})`
        );
        rawSum += validatedExScore;
        if (validatedExScore / exMeta.maxScore < 0.6) {
          weakTopics.push(exMeta.title);
        }
      }

      const authoritativeMaxScore = session.maxScore || MOCK_SUJET_TOTAL_MAX_SCORE;
      const authoritativeScore = assertValidQuarterPointScore(
        Number(rawSum.toFixed(2)),
        authoritativeMaxScore,
        'mockTotalScore'
      );
      const accuracyPercent = Math.max(
        0,
        Math.min(100, Math.round((authoritativeScore / authoritativeMaxScore) * 100))
      );

      // Compute duration strictly from server wall-clock since session start (never client-supplied)
      const now = new Date();
      const serverElapsedSec = Math.max(
        1,
        Math.round((now.getTime() - new Date(session.startedAt).getTime()) / 1000)
      );
      const safeDuration = Math.max(
        1,
        Math.min(session.plannedDurationSeconds, serverElapsedSec)
      );

      const [attempt] = await tx
        .insert(quizAttempts)
        .values({
          profileUid: params.uid,
          subjectName: session.subjectName,
          attemptType: 'TIMED_MOCK',
          score: authoritativeScore,
          maxScore: authoritativeMaxScore,
          accuracyPercent,
          durationSeconds: safeDuration,
          weakTopicsJson: weakTopics.slice(0, 8),
          idempotencyKey: cleanIdempotencyKey,
          completedAt: now,
        })
        .returning();

      await tx
        .update(mockExamSessions)
        .set({
          status: 'SUBMITTED',
          submittedAt: now,
          attemptId: attempt.id,
        })
        .where(eq(mockExamSessions.id, session.id));

      const allSubjects = await tx
        .select({
          id: subjects.id,
          code: subjects.code,
          name: subjects.name,
          arabicName: subjects.arabicName,
          coefficient: subjects.coefficient,
          colorToken: subjects.colorToken,
        })
        .from(subjects);
      const matchedSubject = resolveCanonicalSubject(session.subjectName, allSubjects);
      const recordedMockMinutes = durationSecondsToRecordedMinutes(safeDuration);

      // Update subject-level student_progress cache ONLY when at least one exercise was genuinely graded
      if (gradeRows.length > 0 && matchedSubject) {
        const subId = matchedSubject.id;
        const weakTag = weakTopics[0] ?? '';

        await tx
          .insert(studentProgress)
          .values({
            profileUid: params.uid,
            subjectId: subId,
            examId: null,
            lessonId: null,
            masteryPercent: accuracyPercent,
            studyMinutes: recordedMockMinutes,
            status: accuracyPercent >= 80 ? 'MASTERED' : 'IN_PROGRESS',
            weakTopicTag: weakTag,
            lastAccessedAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [studentProgress.profileUid, studentProgress.subjectId],
            targetWhere: sql`${studentProgress.subjectId} IS NOT NULL AND ${studentProgress.examId} IS NULL AND ${studentProgress.lessonId} IS NULL`,
            set: {
              masteryPercent: accuracyPercent,
              studyMinutes: sql`${studentProgress.studyMinutes} + ${recordedMockMinutes}`,
              status: accuracyPercent >= 80 ? 'MASTERED' : 'IN_PROGRESS',
              weakTopicTag: weakTag ? weakTag : sql`${studentProgress.weakTopicTag}`,
              lastAccessedAt: now,
              updatedAt: now,
            },
          });
      }

      // Single-source-of-truth timestamped study activity event (idempotent per attempt)
      await recordLearningActivityEventInTx(tx, {
        profileUid: params.uid,
        activityType: 'MOCK_EXAM',
        sourceTable: 'quiz_attempts',
        sourceId: attempt.id,
        subjectId: matchedSubject?.id ?? null,
        durationMinutes: recordedMockMinutes,
        exerciseCountDelta: 1,
        label: session.subjectName,
        idempotencyKey: `attempt:${attempt.id}`,
        occurredAt: now,
      });

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        attempt,
        gradedExercisesCount: gradeRows.length,
        totalExercisesCount: sujetExercises.length,
        idempotentReplay: false,
      };
    });
  } catch (error) {
    if (ownershipViolationState.ownerUid) {
      await recordAuditLog({
        actorUid: params.uid,
        action: 'UNAUTHORIZED_MOCK_SESSION_SUBMIT',
        entityType: 'mock_exam_session',
        entityId: String(params.sessionId),
        metadata: { ownerUid: ownershipViolationState.ownerUid },
      });
    }
    if (error instanceof AssessmentError) {
      throw error;
    }
    logger.error('db_error', { operation: 'recordMockExamAttempt', error });
    throw new Error('Unable to record mock exam session.', { cause: error });
  }
}
