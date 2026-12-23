import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { documents } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestDelete = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const docId = Number(context.params?.docId);
    if (!Number.isInteger(docId) || docId <= 0) {
      return errorResponse('Invalid document ID.', 400, 'INVALID_DOCUMENT_ID');
    }

    const db = await createD1Db(context.env);

    const [existing] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, docId))
      .limit(1);

    if (!existing) {
      return errorResponse('Document not found.', 404, 'DOCUMENT_NOT_FOUND');
    }

    await db
      .delete(documents)
      .where(eq(documents.id, docId));

    return jsonResponse({ deleted: true, docId });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
