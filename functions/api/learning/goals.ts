import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { studentProfiles } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPut = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ dailyGoalMinutes?: number; targetGrade?: number }>(context.request);

    const [profile] = await db
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, token.uid))
      .limit(1);

    if (!profile) {
      return errorResponse('Student profile not found.', 404, 'PROFILE_NOT_FOUND');
    }

    const updates: Record<string, unknown> = {};
    if (body.dailyGoalMinutes !== undefined) updates.dailyGoalMinutes = body.dailyGoalMinutes;
    if (body.targetGrade !== undefined) updates.targetGrade = body.targetGrade;

    if (Object.keys(updates).length === 0) {
      return errorResponse('Invalid learning goals payload.', 400, 'INVALID_LEARNING_GOALS');
    }

    await db
      .update(studentProfiles)
      .set(updates)
      .where(eq(studentProfiles.profileUid, token.uid));

    return jsonResponse({ dailyGoalMinutes: body.dailyGoalMinutes ?? profile.dailyGoalMinutes, targetGrade: body.targetGrade ?? profile.targetGrade });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
