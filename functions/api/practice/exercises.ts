import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { exercises } from '../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';

const VALID_TYPES = new Set(['ALL', 'MCQ', 'TRUE_FALSE', 'PROBLEM_SOLVING']);

export const onRequestGet = async (context: any) => {
  try {
    await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const url = new URL(context.request.url);
    const type = url.searchParams.get('type') ?? 'ALL';
    if (!VALID_TYPES.has(type)) {
      return errorResponse('Invalid exercise type.', 400, 'INVALID_EXERCISE_TYPE');
    }

    const rawSub = url.searchParams.get('subjectId');
    let subjectId: number | undefined;
    if (rawSub !== null) {
      subjectId = Number(rawSub);
      if (!Number.isInteger(subjectId) || subjectId <= 0) {
        return errorResponse('Invalid subject ID.', 400, 'INVALID_SUBJECT_ID');
      }
    }

    const conditions = [eq(exercises.isPublished, true)];
    if (subjectId !== undefined) {
      conditions.push(eq(exercises.subjectId, subjectId));
    }
    if (type !== 'ALL') {
      conditions.push(eq(exercises.exerciseType, type));
    }

    const exercisesList = await db
      .select({
        id: exercises.id,
        subjectId: exercises.subjectId,
        branchId: exercises.branchId,
        lessonId: exercises.lessonId,
        exerciseType: exercises.exerciseType,
        difficulty: exercises.difficulty,
        sourceTag: exercises.sourceTag,
        promptText: exercises.promptText,
        formulaLatex: exercises.formulaLatex,
        optionsJson: exercises.optionsJson,
        points: exercises.points,
        createdAt: exercises.createdAt,
      })
      .from(exercises)
      .where(and(...conditions));

    return jsonResponse({
      exercises: exercisesList,
      quizzes: [],
      recentAttempts: [],
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
