import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  exercises,
  quizAnswers,
  quizAttempts,
  quizzes,
  studentProgress,
  subjects,
} from './schema.ts';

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

    const [rows, quizRows] = await Promise.all([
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
      db.select().from(quizzes).where(eq(quizzes.isPublished, true)).orderBy(asc(quizzes.id)),
    ]);

    const items: PublicExerciseItem[] = rows.map((r) => ({
      id: r.exercise.id,
      subjectId: r.exercise.subjectId,
      subjectName: r.subjectName ?? 'Mathématiques',
      subjectArabicName: r.subjectArabicName ?? '',
      exerciseType:
        r.exercise.exerciseType === 'TRUE_FALSE' || r.exercise.exerciseType === 'PROBLEM_SOLVING'
          ? r.exercise.exerciseType
          : 'MCQ',
      difficulty: r.exercise.difficulty,
      sourceTag: r.exercise.sourceTag,
      promptText: r.exercise.promptText,
      formulaLatex: r.exercise.formulaLatex,
      options: Array.isArray(r.exercise.optionsJson) ? r.exercise.optionsJson : [],
      points: r.exercise.points,
    }));

    return { exercises: items, quizzes: quizRows };
  } catch (error) {
    console.error('Database error in listPracticeExercises:', error);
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
    console.error('Database error in listStudentAttempts:', error);
    throw new Error('Unable to load attempt history.', { cause: error });
  }
}

export async function getExerciseById(exerciseId: number) {
  try {
    const rows = await db
      .select({
        exercise: exercises,
        subjectName: subjects.name,
      })
      .from(exercises)
      .leftJoin(subjects, eq(exercises.subjectId, subjects.id))
      .where(eq(exercises.id, exerciseId))
      .limit(1);

    return rows[0] ?? null;
  } catch (error) {
    console.error('Database error in getExerciseById:', error);
    throw new Error('Unable to load exercise.', { cause: error });
  }
}

/**
 * Atomically persists an exercise attempt, its companion `quiz_answers` row,
 * and the subject-level `student_progress` upsert inside a single short
 * PostgreSQL transaction. Uses PostgreSQL `ON CONFLICT` on the partial unique
 * subject index so concurrent submissions never create duplicate progress rows
 * or lose study minutes.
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
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  const cleanIdempotencyKey = params.idempotencyKey?.trim().slice(0, 128) || null;

  try {
    return await db.transaction(async (tx) => {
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

      let isCorrect = false;
      let earnedPoints = 0;

      if (ex.exerciseType === 'PROBLEM_SOLVING') {
        const clamped = Math.max(0, Math.min(ex.points, Number(params.aiGradedScore ?? 0)));
        earnedPoints = Number(clamped.toFixed(2));
        isCorrect = earnedPoints >= ex.points * 0.6;
      } else {
        isCorrect =
          params.submittedAnswer.trim().toUpperCase() === ex.correctAnswer.trim().toUpperCase();
        earnedPoints = isCorrect ? ex.points : 0;
      }

      const accuracyPercent = ex.points > 0 ? Math.round((earnedPoints / ex.points) * 100) : 0;
      const weakTopics = isCorrect ? [] : [ex.sourceTag];
      const safeDuration = Math.max(1, Math.min(7200, Math.round(params.timeSpentSeconds)));
      const now = new Date();

      const [attempt] = await tx
        .insert(quizAttempts)
        .values({
          profileUid: params.uid,
          subjectName,
          attemptType: ex.exerciseType,
          score: earnedPoints,
          maxScore: ex.points,
          accuracyPercent,
          durationSeconds: safeDuration,
          weakTopicsJson: weakTopics,
          idempotencyKey: cleanIdempotencyKey,
        })
        .returning();

      await tx.insert(quizAnswers).values({
        attemptId: attempt.id,
        exerciseId: ex.id,
        selectedAnswer: params.submittedAnswer.slice(0, 2000),
        isCorrect,
        timeSpentSeconds: safeDuration,
        aiFeedback: params.aiFeedback ?? '',
      });

      // Atomic UPSERT into subject-level student_progress (no read-before-write race or lost updates)
      const addedMinutes = Math.max(1, Math.round(safeDuration / 60));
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

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        attemptId: attempt.id,
        exerciseId: ex.id,
        exerciseType: ex.exerciseType,
        isCorrect,
        earnedPoints,
        maxPoints: ex.points,
        accuracyPercent,
        correctAnswer: ex.correctAnswer,
        explanation: ex.explanationJson,
        trapTip: ex.trapTip,
        aiFeedback: params.aiFeedback ?? null,
        idempotentReplay: false,
      };
    });
  } catch (error) {
    console.error('Database error in gradeAndPersistExerciseAnswer:', error);
    throw new Error('Unable to record practice answer.', { cause: error });
  }
}

export async function recordMockExamAttempt(
  params: {
    uid: string;
    subjectName: string;
    score: number;
    maxScore: number;
    durationSeconds: number;
    wilayaLabel: string;
    weakTopics: string[];
    idempotencyKey?: string | null;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  const cleanIdempotencyKey = params.idempotencyKey?.trim().slice(0, 128) || null;

  try {
    return await db.transaction(async (tx) => {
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
          return existingAttempt;
        }
      }

      const safeMax = Math.max(1, params.maxScore);
      const safeScore = Math.max(0, Math.min(safeMax, Number(params.score)));
      const accuracyPercent = Math.round((safeScore / safeMax) * 100);
      const safeDuration = Math.max(30, Math.min(18000, Math.round(params.durationSeconds)));
      const now = new Date();

      const [attempt] = await tx
        .insert(quizAttempts)
        .values({
          profileUid: params.uid,
          subjectName: params.subjectName,
          attemptType: 'TIMED_MOCK',
          score: Number(safeScore.toFixed(2)),
          maxScore: safeMax,
          accuracyPercent,
          durationSeconds: safeDuration,
          weakTopicsJson: params.weakTopics.slice(0, 8),
          idempotencyKey: cleanIdempotencyKey,
        })
        .returning();

      // Atomic subject progress upsert inside the same transaction
      const matchingSubject = await tx
        .select()
        .from(subjects)
        .where(sql`lower(${subjects.name}) LIKE lower(${'%' + params.subjectName.slice(0, 6) + '%'})`)
        .limit(1);

      if (matchingSubject.length > 0) {
        const subId = matchingSubject[0].id;
        const mins = Math.max(5, Math.round(safeDuration / 60));
        const weakTag = params.weakTopics[0] ?? '';

        await tx
          .insert(studentProgress)
          .values({
            profileUid: params.uid,
            subjectId: subId,
            examId: null,
            lessonId: null,
            masteryPercent: accuracyPercent,
            studyMinutes: mins,
            status: accuracyPercent >= 80 ? 'MASTERED' : 'IN_PROGRESS',
            weakTopicTag: weakTag,
            lastAccessedAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [studentProgress.profileUid, studentProgress.subjectId],
            targetWhere: sql`${studentProgress.subjectId} IS NOT NULL AND ${studentProgress.examId} IS NULL AND ${studentProgress.lessonId} IS NULL`,
            set: {
              masteryPercent: sql`GREATEST(${studentProgress.masteryPercent}, ${accuracyPercent})`,
              studyMinutes: sql`${studentProgress.studyMinutes} + ${mins}`,
              status:
                accuracyPercent >= 80
                  ? 'MASTERED'
                  : sql`CASE WHEN ${studentProgress.masteryPercent} >= 80 THEN 'MASTERED' ELSE 'IN_PROGRESS' END`,
              weakTopicTag: weakTag ? weakTag : sql`${studentProgress.weakTopicTag}`,
              lastAccessedAt: now,
              updatedAt: now,
            },
          });
      }

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return attempt;
    });
  } catch (error) {
    console.error('Database error in recordMockExamAttempt:', error);
    throw new Error('Unable to record mock exam session.', { cause: error });
  }
}
