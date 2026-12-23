import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { studentProgress } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await context.request.json();

    const exerciseId = body.exerciseId;
    if (!exerciseId) {
      return errorResponse('Exercise ID required.', 400, 'MISSING_EXERCISE_ID');
    }

    const [existing] = await db
      .select()
      .from(studentProgress)
      .where(eq(studentProgress.examId, exerciseId))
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
