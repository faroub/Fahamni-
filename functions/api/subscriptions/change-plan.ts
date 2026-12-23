import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { subscriptions } from '../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ planTier?: string; billingCycle?: string }>(context.request);

    const planTier = body.planTier || 'STUDENT_PRO';
    const billingCycle = body.billingCycle || 'MONTHLY';

    const existing = await db
      .select()
      .from(subscriptions)
      .where(and(
        eq(subscriptions.profileUid, token.uid),
        eq(subscriptions.status, 'ACTIVE')
      ))
      .limit(1);

    if (existing.length > 0) {
      return errorResponse('You already have an active subscription.', 409, 'ACTIVE_SUBSCRIPTION_EXISTS');
    }

    const priceDzd = planTier === 'PREMIUM' ? 25000 : 12000;

    const [newSubscription] = await db
      .insert(subscriptions)
      .values({
        profileUid: token.uid,
        planTier,
        billingCycle,
        priceDzd,
        status: 'PENDING_PAYMENT',
        aiDailyLimit: planTier === 'PREMIUM' ? 50 : 25,
      })
      .returning();

    return jsonResponse({ subscription: newSubscription, settlementRequired: true }, 202);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
