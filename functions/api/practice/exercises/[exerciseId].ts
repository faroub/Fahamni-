import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { exercises } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);

    const exerciseId = Number(context.params?.exerciseId);
    if (!Number.isInteger(exerciseId) || exerciseId <= 0) {
      return errorResponse('Invalid exercise ID.', 400, 'INVALID_EXERCISE_ID');
    }

    const [exercise] = await db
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
        isPublished: exercises.isPublished,
        createdAt: exercises.createdAt,
      })
      .from(exercises)
      .where(eq(exercises.id, exerciseId))
      .limit(1);

    if (!exercise) {
      return errorResponse('Exercise not found.', 404, 'EXERCISE_NOT_FOUND');
    }

    return jsonResponse({ exercise });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
