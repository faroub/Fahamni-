import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { exercises } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);

    const type = typeof context.request.url === 'string' ? new URL(context.request.url).searchParams.get('type') : 'ALL';
    const rawSub = new URL(context.request.url).searchParams.get('subjectId');
    const subjectId = rawSub ? Number(rawSub) : undefined;

    const [exercisesList] = await db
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
      .where(subjectId ? eq(exercises.subjectId, subjectId) : eq(exercises.isPublished, true));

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
