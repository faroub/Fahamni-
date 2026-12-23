import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { profiles } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);

    const profile = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, token.uid))
      .limit(1);

    if (profile.length === 0 || profile[0].role !== 'ADMIN') {
      return errorResponse('Administrator privileges required.', 403, 'ADMIN_REQUIRED');
    }

    return jsonResponse({ ok: true, message: 'Bootstrap already initialized.' });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
