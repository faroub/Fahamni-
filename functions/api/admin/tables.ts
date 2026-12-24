import { createD1Db, authenticateRequest, jsonResponse, errorResponse, requireAdmin } from '../_shared.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    await requireAdmin(context, token);
    const result = await context.env.DB.prepare(`SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`).all();
    return jsonResponse({ tables: result.results || [] });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Database not ready.', 503, 'DATABASE_UNAVAILABLE');
  }
};
