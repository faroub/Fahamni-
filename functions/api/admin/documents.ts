import { createD1Db, authenticateRequest, jsonResponse, errorResponse, requireAdmin } from '../_shared.ts';
import { documents } from '../../../src/db/schema.d1.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    await requireAdmin(context, token);

    const db = await createD1Db(context.env);

    const docs = await db
      .select()
      .from(documents)
      .orderBy(documents.createdAt);

    return jsonResponse({ documents: docs });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
