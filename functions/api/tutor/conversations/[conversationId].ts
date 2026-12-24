import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../_shared.ts';
import { aiConversations, aiMessages } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const conversationId = Number(context.params?.conversationId);
    if (!Number.isInteger(conversationId) || conversationId <= 0) {
      return errorResponse('Invalid conversation ID.', 400, 'INVALID_CONVERSATION_ID');
    }

    const [conversation] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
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
      .where(eq(aiMessages.conversationId, conversationId))
      .orderBy(aiMessages.createdAt);

    return jsonResponse({ conversation, messages });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};

export const onRequestPatch = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const conversationId = Number(context.params?.conversationId);
    if (!Number.isInteger(conversationId) || conversationId <= 0) {
      return errorResponse('Invalid conversation ID.', 400, 'INVALID_CONVERSATION_ID');
    }

    let body: { title?: string; isSaved?: boolean };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    const [existing] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
      .limit(1);

    if (!existing) {
      return errorResponse('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }

    if (existing.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    const updates: Record<string, unknown> = {};
    if (body.title !== undefined) updates.title = body.title;
    if (body.isSaved !== undefined) updates.isSaved = body.isSaved;

    if (Object.keys(updates).length === 0) {
      return errorResponse('No fields to update.', 400, 'NO_FIELDS_TO_UPDATE');
    }

    await db
      .update(aiConversations)
      .set(updates)
      .where(eq(aiConversations.id, conversationId));

    const [updated] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
      .limit(1);

    return jsonResponse({ conversation: updated });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};

export const onRequestDelete = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const conversationId = Number(context.params?.conversationId);
    if (!Number.isInteger(conversationId) || conversationId <= 0) {
      return errorResponse('Invalid conversation ID.', 400, 'INVALID_CONVERSATION_ID');
    }

    const [existing] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
      .limit(1);

    if (!existing) {
      return errorResponse('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }

    if (existing.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    await db
      .delete(aiConversations)
      .where(eq(aiConversations.id, conversationId));

    return jsonResponse({ deleted: true, id: conversationId });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
