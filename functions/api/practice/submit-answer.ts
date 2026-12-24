import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { studentProgress } from '../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await context.request.json();

    const exerciseId = Number(body.exerciseId);
    if (!Number.isInteger(exerciseId) || exerciseId <= 0) {
      return errorResponse('Invalid exercise ID.', 400, 'INVALID_EXERCISE_ID');
    }

    const [existing] = await db
      .select()
      .from(studentProgress)
      .where(and(eq(studentProgress.profileUid, token.uid), eq(studentProgress.examId, exerciseId)))
      .limit(1);

    if (existing) {
      return jsonResponse({ result: existing, idempotentReplay: true });
    }

    const [result] = await db
      .insert(studentProgress)
      .values({
        profileUid: token.uid,
        examId: exerciseId,
        masteryPercent: 0,
        studyMinutes: 0,
        status: 'IN_PROGRESS',
      })
      .returning();

    return jsonResponse({ result, idempotentReplay: false }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
