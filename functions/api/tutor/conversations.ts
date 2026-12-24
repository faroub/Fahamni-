import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { aiConversations, aiMessages } from '../../../src/db/schema.d1.ts';
import { eq, desc } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const conversations = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.profileUid, token.uid))
      .orderBy(desc(aiConversations.updatedAt));

    return jsonResponse({ conversations });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ title?: string; subjectName?: string }>(context.request);

    const [conversation] = await db
      .insert(aiConversations)
      .values({
        profileUid: token.uid,
        title: body.title || 'Nouvelle conversation',
        subjectName: body.subjectName || 'Mathématiques',
        dialect: 'ar',
        tone: 'socratic',
        isSaved: false,
        messageCount: 0,
        lastMessagePreview: '',
      })
      .returning();

    return jsonResponse({ conversation }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
