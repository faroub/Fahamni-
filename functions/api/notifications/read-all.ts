import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { notifications } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.profileUid, token.uid));

    return jsonResponse({ ok: true });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
