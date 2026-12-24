import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { mockExamSessions } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await context.request.json();

    const [session] = await db
      .insert(mockExamSessions)
      .values({
        profileUid: token.uid,
        sujetNumber: body.sujetNumber ?? 1,
        subjectName: body.subjectName || 'Mathématiques',
        wilayaLabel: body.wilayaLabel || 'Alger',
        plannedDurationSeconds: body.plannedDurationSeconds ?? 12600,
      })
      .returning();

    return jsonResponse({ session }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
