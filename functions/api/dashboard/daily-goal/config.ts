import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { dailyGoalSchedules } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPut = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);

    let body: { goalType?: string; targetMinutes?: number; targetExercises?: number };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.goalType || !body.targetMinutes || !body.targetExercises) {
      return errorResponse('goalType, targetMinutes, and targetExercises are required.', 400, 'MISSING_FIELDS');
    }

    const db = await createD1Db(context.env);

    const today = new Date().toISOString().slice(0, 10);

    const [existing] = await db
      .select()
      .from(dailyGoalSchedules)
      .where(eq(dailyGoalSchedules.profileUid, token.uid))
      .limit(1);

    if (existing) {
      await db
        .update(dailyGoalSchedules)
        .set({
          goalType: body.goalType,
          targetMinutes: body.targetMinutes,
          targetExercises: body.targetExercises,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(dailyGoalSchedules.profileUid, token.uid));
    } else {
      await db.insert(dailyGoalSchedules).values({
        profileUid: token.uid,
        effectiveFromDateUtc: today,
        goalType: body.goalType,
        targetMinutes: body.targetMinutes,
        targetExercises: body.targetExercises,
      });
    }

    return jsonResponse({ ok: true });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
