import { createD1Db, authenticateRequest, jsonResponse, errorResponse, requireAdmin } from '../_shared.ts';
import { subscriptions } from '../../../src/db/schema.d1.ts';
import { eq, desc } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    await requireAdmin(context, token);
    const db = await createD1Db(context.env);

    const subs = await db
      .select()
      .from(subscriptions)
      .orderBy(desc(subscriptions.createdAt));

    return jsonResponse({ subscriptions: subs });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
