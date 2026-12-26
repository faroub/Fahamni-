import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { getDailyStudyGoalSnapshotD1 } from './daily-goal/snapshotD1.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const dailyGoalProgress = await getDailyStudyGoalSnapshotD1(db, token.uid);
    return jsonResponse({ dailyGoalProgress });
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
