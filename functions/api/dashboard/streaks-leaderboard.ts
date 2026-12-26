import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { getStreaksLeaderboardD1 } from './leaderboardLogic.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const payload = await getStreaksLeaderboardD1(db, token.uid);
    return jsonResponse(payload);
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
