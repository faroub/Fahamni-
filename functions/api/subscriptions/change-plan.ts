import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { subscriptions, auditLogs } from '../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';

const VALID_PLAN_TIERS = ['STUDENT_PRO', 'PREMIUM'] as const;
const VALID_BILLING_CYCLES = ['MONTHLY', 'YEARLY'] as const;

const PLAN_PRICES: Record<string, Record<string, number>> = {
  STUDENT_PRO: { MONTHLY: 12000, YEARLY: 120000 },
  PREMIUM: { MONTHLY: 25000, YEARLY: 250000 },
};

const PLAN_AI_LIMITS: Record<string, number> = {
  STUDENT_PRO: 25,
  PREMIUM: 50,
};

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ planTier?: string; billingCycle?: string }>(context.request);

    // Strict validation
    const planTier = body.planTier;
    if (!planTier || !VALID_PLAN_TIERS.includes(planTier as any)) {
      return errorResponse('Invalid plan tier. Must be STUDENT_PRO or PREMIUM.', 400, 'INVALID_PLAN_TIER');
    }

    const billingCycle = body.billingCycle;
    if (!billingCycle || !VALID_BILLING_CYCLES.includes(billingCycle as any)) {
      return errorResponse('Invalid billing cycle. Must be MONTHLY or YEARLY.', 400, 'INVALID_BILLING_CYCLE');
    }

    // Authoritative price resolution (server-side, not from client)
    const priceDzd = PLAN_PRICES[planTier][billingCycle];

    const existing = await db
      .select()
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.profileUid, token.uid),
          eq(subscriptions.status, 'ACTIVE')
        )
      )
      .limit(1);

    if (existing.length > 0) {
      return errorResponse('You already have an active subscription.', 409, 'ACTIVE_SUBSCRIPTION_EXISTS');
    }

    const [newSubscription] = await db
      .insert(subscriptions)
      .values({
        profileUid: token.uid,
        planTier,
        billingCycle,
        priceDzd,
        status: 'PENDING_PAYMENT',
        aiDailyLimit: PLAN_AI_LIMITS[planTier],
      })
      .returning();

    // Audit log
    try {
      await db.insert(auditLogs).values({
        actorUid: token.uid,
        action: 'SUBSCRIPTION_PLAN_CHANGED',
        entityType: 'subscription',
        entityId: String(newSubscription.id),
        metadata: { planTier, billingCycle, priceDzd },
      });
    } catch {
      // Audit logging should not fail the request
    }

    return jsonResponse({ subscription: newSubscription, settlementRequired: true }, 202);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};