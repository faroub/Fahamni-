import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';

export const onRequestGet = async (context: any) => {
  try {
    await authenticateRequest(context.request);
    const result = await context.env.DB.prepare(`SELECT COUNT(*) as count FROM profiles`).first();
    return jsonResponse({ profileCount: result?.count || 0 });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Database not ready.', 503, 'DATABASE_UNAVAILABLE');
  }
};
