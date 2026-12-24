import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../../_shared.ts';
import { aiMessages, aiConversations } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const conversationId = context.params?.conversationId;
    if (!conversationId) {
      return errorResponse('Conversation ID required.', 400, 'MISSING_CONVERSATION_ID');
    }

    const [conversation] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, parseInt(conversationId)))
      .limit(1);

    if (!conversation) {
      return errorResponse('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }

    if (conversation.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    const messages = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, parseInt(conversationId)))
      .orderBy(aiMessages.createdAt);

    return jsonResponse({ messages });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
