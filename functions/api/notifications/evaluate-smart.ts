import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { notifications } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ tzOffsetMinutes?: number }>(context.request);

    const tzOffsetMinutes = body.tzOffsetMinutes ?? 60;
    if (
      typeof tzOffsetMinutes !== 'number' ||
      !Number.isFinite(tzOffsetMinutes) ||
      tzOffsetMinutes < -720 ||
      tzOffsetMinutes > 840
    ) {
      return errorResponse('tzOffsetMinutes must be between -720 and 840.', 400, 'INVALID_TIMEZONE_OFFSET');
    }

    const result = {
      insight: {
        peakWindowHours: [18, 20, 22],
        timezone: `UTC${tzOffsetMinutes >= 0 ? '+' : ''}${tzOffsetMinutes}`,
        recommendedStudyTime: '20:00',
      },
      notificationCreated: false,
    };

    return jsonResponse(result);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
