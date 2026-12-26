import { createD1Db, authenticateRequest, jsonResponse, errorResponse , authenticateRequestWithDb} from '../../_shared.ts';
import { dailyGoalSchedules } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPut = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);

    let body: { goalType?: string; targetMinutes?: number; targetExercises?: number };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.goalType || !body.targetMinutes || !body.targetExercises) {
      return errorResponse('goalType, targetMinutes, and targetExercises are required.', 400, 'MISSING_FIELDS');
    }

    const validGoalTypes = ['TIME', 'EXERCISES'];
    if (!validGoalTypes.includes(body.goalType)) {
      return errorResponse('Invalid goalType. Must be TIME or EXERCISES.', 400, 'INVALID_GOAL_TYPE');
    }
    if (
      typeof body.targetMinutes !== 'number' ||
      !Number.isFinite(body.targetMinutes) ||
      body.targetMinutes < 1 ||
      body.targetMinutes > 1440
    ) {
      return errorResponse('targetMinutes must be between 1 and 1440.', 400, 'INVALID_TARGET_MINUTES');
    }
    if (
      typeof body.targetExercises !== 'number' ||
      !Number.isFinite(body.targetExercises) ||
      body.targetExercises < 1 ||
      body.targetExercises > 500
    ) {
      return errorResponse('targetExercises must be between 1 and 500.', 400, 'INVALID_TARGET_EXERCISES');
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
