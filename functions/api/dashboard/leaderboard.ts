import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { getWeeklyLeaderboardD1 } from './leaderboardLogic.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const url = new URL(context.request.url);
    const rawScope = url.searchParams.get('scope') ?? 'ALL';
    const rawSort = url.searchParams.get('sortBy') ?? 'OVERALL';
    const scope = rawScope === 'LEVEL' ? 'LEVEL' : 'ALL';
    const sortBy = rawSort === 'HOURS' || rawSort === 'QUIZZES' ? rawSort : 'OVERALL';
    const leaderboard = await getWeeklyLeaderboardD1(db, token.uid, scope, sortBy);
    return jsonResponse(leaderboard);
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
