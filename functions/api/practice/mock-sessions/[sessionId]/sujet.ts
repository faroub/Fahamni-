import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../../_shared.ts';
import { mockExamSessions } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPatch = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const sessionId = Number(context.params?.sessionId);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return errorResponse('Invalid mock session ID.', 400, 'INVALID_SESSION_ID');
    }

    const body = await context.request.json();
    const sujetNumber = body.sujetNumber;

    if (!sujetNumber || ![1, 2].includes(sujetNumber)) {
      return errorResponse('Invalid sujet number.', 400, 'INVALID_SUJET');
    }

    const [existing] = await db
      .select()
      .from(mockExamSessions)
      .where(eq(mockExamSessions.id, sessionId))
      .limit(1);

    if (!existing) {
      return errorResponse('Mock session not found.', 404, 'SESSION_NOT_FOUND');
    }

    if (existing.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    const [session] = await db
      .update(mockExamSessions)
      .set({ sujetNumber })
      .where(eq(mockExamSessions.id, sessionId))
      .returning();

    return jsonResponse({ session });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
