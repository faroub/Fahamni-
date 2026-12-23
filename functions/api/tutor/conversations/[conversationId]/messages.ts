import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../../_shared.ts';
import { aiMessages } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);

    const conversationId = context.params?.conversationId;
    if (!conversationId) {
      return errorResponse('Conversation ID required.', 400, 'MISSING_CONVERSATION_ID');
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
