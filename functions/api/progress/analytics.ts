import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { studentProgress } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const rawTf = new URL(context.request.url).searchParams.get('timeframe') || 'year';
    const timeframe = rawTf === 'week' || rawTf === 'month' || rawTf === 'term2' ? rawTf : 'year';

    const [progress] = await db
      .select()
      .from(studentProgress)
      .where(eq(studentProgress.profileUid, token.uid))
      .limit(1);

    return jsonResponse({
      analytics: {
        timeframe,
        masteryPercent: progress?.masteryPercent ?? 0,
        studyMinutes: progress?.studyMinutes ?? 0,
        status: progress?.status ?? 'NOT_STARTED',
      },
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
