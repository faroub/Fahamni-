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

export async function gradeAndPersistExerciseAnswer(params: {
  uid: string;
  exerciseId: number;
  submittedAnswer: string;
  timeSpentSeconds: number;
  aiGradedScore?: number;
  aiFeedback?: string;
}) {
  try {
    const row = await getExerciseById(params.exerciseId);
    if (!row) {
      return null;
    }

    const ex = row.exercise;
    const subjectName = row.subjectName ?? 'Mathématiques';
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

    const [attempt] = await db
      .insert(quizAttempts)
      .values({
        profileUid: params.uid,
        subjectName,
        attemptType: ex.exerciseType,
        score: earnedPoints,
        maxScore: ex.points,
        accuracyPercent,
        durationSeconds: Math.max(1, Math.min(7200, Math.round(params.timeSpentSeconds))),
        weakTopicsJson: weakTopics,
      })
      .returning();

    await db.insert(quizAnswers).values({
      attemptId: attempt.id,
      exerciseId: ex.id,
      selectedAnswer: params.submittedAnswer.slice(0, 2000),
      isCorrect,
      timeSpentSeconds: Math.max(1, Math.min(7200, Math.round(params.timeSpentSeconds))),
      aiFeedback: params.aiFeedback ?? '',
    });

    // Update or insert subject-level student_progress row (where lessonId & examId are null)
    const addedMinutes = Math.max(1, Math.round(params.timeSpentSeconds / 60));
    if (ex.subjectId) {
      const existingProg = await db
        .select()
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, params.uid),
            eq(studentProgress.subjectId, ex.subjectId),
            sql`${studentProgress.examId} IS NULL`,
            sql`${studentProgress.lessonId} IS NULL`
          )
        )
        .limit(1);

      if (existingProg.length > 0) {
        const cur = existingProg[0];
        const nextMastery = isCorrect
          ? Math.min(100, Math.max(cur.masteryPercent + 4, 45))
          : Math.max(20, cur.masteryPercent - 2);
        await db
          .update(studentProgress)
          .set({
            masteryPercent: nextMastery,
            studyMinutes: cur.studyMinutes + addedMinutes,
            status: nextMastery >= 85 ? 'MASTERED' : 'IN_PROGRESS',
            weakTopicTag: isCorrect ? cur.weakTopicTag : ex.sourceTag,
            lastAccessedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(studentProgress.id, cur.id));
      } else {
        await db.insert(studentProgress).values({
          profileUid: params.uid,
          subjectId: ex.subjectId,
          masteryPercent: isCorrect ? 65 : 35,
          studyMinutes: addedMinutes,
          status: 'IN_PROGRESS',
          weakTopicTag: isCorrect ? '' : ex.sourceTag,
          lastAccessedAt: new Date(),
          updatedAt: new Date(),
        });
      }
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
    };
  } catch (error) {
    console.error('Database error in gradeAndPersistExerciseAnswer:', error);
    throw new Error('Unable to record practice answer.', { cause: error });
  }
}

export async function recordMockExamAttempt(params: {
  uid: string;
  subjectName: string;
  score: number;
  maxScore: number;
  durationSeconds: number;
  wilayaLabel: string;
  weakTopics: string[];
}) {
  try {
    const safeMax = Math.max(1, params.maxScore);
    const safeScore = Math.max(0, Math.min(safeMax, Number(params.score)));
    const accuracyPercent = Math.round((safeScore / safeMax) * 100);

    const [attempt] = await db
      .insert(quizAttempts)
      .values({
        profileUid: params.uid,
        subjectName: params.subjectName,
        attemptType: 'TIMED_MOCK',
        score: Number(safeScore.toFixed(2)),
        maxScore: safeMax,
        accuracyPercent,
        durationSeconds: Math.max(30, Math.min(18000, Math.round(params.durationSeconds))),
        weakTopicsJson: params.weakTopics.slice(0, 8),
      })
      .returning();

    // Also record study time in student_progress for matching subject if found
    const matchingSubject = await db
      .select()
      .from(subjects)
      .where(sql`lower(${subjects.name}) LIKE lower(${'%' + params.subjectName.slice(0, 6) + '%'})`)
      .limit(1);

    if (matchingSubject.length > 0) {
      const subId = matchingSubject[0].id;
      const mins = Math.max(5, Math.round(params.durationSeconds / 60));
      const existing = await db
        .select()
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, params.uid),
            eq(studentProgress.subjectId, subId),
            sql`${studentProgress.examId} IS NULL`,
            sql`${studentProgress.lessonId} IS NULL`
          )
        )
        .limit(1);

      if (existing.length > 0) {
        await db
          .update(studentProgress)
          .set({
            masteryPercent: Math.max(existing[0].masteryPercent, accuracyPercent),
            studyMinutes: existing[0].studyMinutes + mins,
            status: accuracyPercent >= 80 ? 'MASTERED' : 'IN_PROGRESS',
            weakTopicTag: params.weakTopics[0] ?? existing[0].weakTopicTag,
            lastAccessedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(studentProgress.id, existing[0].id));
      } else {
        await db.insert(studentProgress).values({
          profileUid: params.uid,
          subjectId: subId,
          masteryPercent: accuracyPercent,
          studyMinutes: mins,
          status: accuracyPercent >= 80 ? 'MASTERED' : 'IN_PROGRESS',
          weakTopicTag: params.weakTopics[0] ?? '',
          lastAccessedAt: new Date(),
          updatedAt: new Date(),
        });
      }
    }

    return attempt;
  } catch (error) {
    console.error('Database error in recordMockExamAttempt:', error);
    throw new Error('Unable to record mock exam session.', { cause: error });
  }
}
