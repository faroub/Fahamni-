import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../_shared.ts';
import { notifications } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const id = Number(context.params?.id);
    if (!Number.isInteger(id) || id <= 0) {
      return errorResponse('Invalid notification id.', 400, 'INVALID_NOTIFICATION_ID');
    }

    const [existing] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.id, id))
      .limit(1);

    if (!existing) {
      return errorResponse('Notification not found.', 404, 'NOTIFICATION_NOT_FOUND');
    }

    if (existing.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    const [updated] = await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.id, id))
      .returning();

    return jsonResponse({ notification: updated });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
