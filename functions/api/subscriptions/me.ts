import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { subscriptions } from '../../../src/db/schema.d1.ts';
import { eq, desc } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const subscription = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.profileUid, token.uid))
      .orderBy(desc(subscriptions.createdAt))
      .limit(1);

    if (subscription.length === 0) {
      return jsonResponse({
        planTier: 'FREE',
        status: 'PENDING_PAYMENT',
        aiDailyLimit: 15,
        creditsDzd: 0,
      });
    }

    return jsonResponse({ subscription: subscription[0] });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
