import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { exams } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPatch = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const examId = Number(context.params?.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return errorResponse('Invalid exam ID.', 400, 'INVALID_EXAM_ID');
    }

    const body = await context.request.json();

    const db = await createD1Db(context.env);

    const [existing] = await db
      .select()
      .from(exams)
      .where(eq(exams.id, examId))
      .limit(1);

    if (!existing) {
      return errorResponse('Exam not found.', 404, 'EXAM_NOT_FOUND');
    }

    const updates: Record<string, unknown> = {};
    if (body.title !== undefined) updates.title = body.title;
    if (body.publicationStatus !== undefined) updates.publicationStatus = body.publicationStatus;
    if (body.verificationStatus !== undefined) updates.verificationStatus = body.verificationStatus;

    if (Object.keys(updates).length === 0) {
      return errorResponse('No fields to update.', 400, 'NO_FIELDS_TO_UPDATE');
    }

    const [updated] = await db
      .update(exams)
      .set(updates)
      .where(eq(exams.id, examId))
      .returning();

    return jsonResponse({ exam: updated });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
