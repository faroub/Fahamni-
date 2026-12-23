import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { documents } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const db = await createD1Db(context.env);

    const result = await db
      .delete(documents)
      .where(eq(documents.uploadedByUid, token.uid));

    return jsonResponse({ ok: true, deleted: true });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
