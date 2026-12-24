import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../../_shared.ts';
import { aiMessages, aiConversations } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const messageId = Number(context.params?.messageId);
    if (!Number.isInteger(messageId) || messageId <= 0) {
      return errorResponse('Invalid message ID.', 400, 'INVALID_MESSAGE_ID');
    }

    let body: { rating: number };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (body.rating !== 1 && body.rating !== -1) {
      return errorResponse('Rating must be 1 (helpful) or -1 (not helpful).', 400, 'INVALID_RATING');
    }

    const [message] = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.id, messageId))
      .limit(1);

    if (!message) {
      return errorResponse('Message not found.', 404, 'MESSAGE_NOT_FOUND');
    }

    const [conversation] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, message.conversationId))
      .limit(1);

    if (!conversation || conversation.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    await db
      .update(aiMessages)
      .set({ feedbackRating: body.rating })
      .where(eq(aiMessages.id, messageId));

    const [updated] = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.id, messageId))
      .limit(1);

    return jsonResponse({ message: updated });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
