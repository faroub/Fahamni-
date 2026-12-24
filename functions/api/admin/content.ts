import { createD1Db, authenticateRequest, jsonResponse, errorResponse, requireAdmin } from '../_shared.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    await requireAdmin(context, token);
    const [examsResult, usersResult, subsResult] = await Promise.all([
      context.env.DB.prepare(`SELECT COUNT(*) as count FROM exams`).first(),
      context.env.DB.prepare(`SELECT COUNT(*) as count FROM profiles`).first(),
      context.env.DB.prepare(`SELECT COUNT(*) as count FROM subscriptions`).first(),
    ]);

    return jsonResponse({
      examCount: examsResult?.count || 0,
      userCount: usersResult?.count || 0,
      subscriptionCount: subsResult?.count || 0,
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Database not ready.', 503, 'DATABASE_UNAVAILABLE');
  }
};
