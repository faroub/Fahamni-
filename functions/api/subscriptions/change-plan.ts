import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { subscriptions, payments, auditLogs } from '../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';
import crypto from 'crypto';
import { createExternalCheckoutSession } from '../../../src/services/paymentGateway.ts';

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
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ planTier?: string; billingCycle?: string }>(context.request);

    const planTier = body.planTier;
    if (!planTier || !VALID_PLAN_TIERS.includes(planTier as any)) {
      return errorResponse('Invalid plan tier. Must be STUDENT_PRO or PREMIUM.', 400, 'INVALID_PLAN_TIER');
    }

    const billingCycle = body.billingCycle;
    if (!billingCycle || !VALID_BILLING_CYCLES.includes(billingCycle as any)) {
      return errorResponse('Invalid billing cycle. Must be MONTHLY or YEARLY.', 400, 'INVALID_BILLING_CYCLE');
    }

    const priceDzd = PLAN_PRICES[planTier][billingCycle];
    const idempotencyKey = `sub-change:${token.uid}:${planTier}:${billingCycle}:${priceDzd}`;

    // Idempotency first
    const [existingPayment] = await db
      .select()
      .from(payments)
      .where(and(eq(payments.profileUid, token.uid), eq(payments.idempotencyKey, idempotencyKey)))
      .limit(1);

    if (existingPayment) {
      if (
        existingPayment.intendedPlanTier !== planTier ||
        existingPayment.intendedBillingCycle !== billingCycle ||
        existingPayment.amountDzd !== priceDzd
      ) {
        return errorResponse('Idempotency key reused with different parameters.', 409, 'IDEMPOTENCY_MISMATCH');
      }
      const [existingSub] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, existingPayment.subscriptionId as number))
        .limit(1);
      return jsonResponse({
        idempotentReplay: true,
        subscription: existingSub,
        settlementRequired: true,
        referenceCode: existingPayment.referenceCode,
        status: existingPayment.status,
        checkoutUrl: existingPayment.checkoutUrl,
      }, 200);
    }

    // Reject if user already has any active subscription
    const [activeSub] = await db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.profileUid, token.uid), eq(subscriptions.status, 'ACTIVE')))
      .limit(1);

    if (activeSub) {
      return errorResponse('You already have an active subscription.', 409, 'ACTIVE_SUBSCRIPTION_EXISTS');
    }

    const [pendingSub] = await db
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.profileUid, token.uid), eq(subscriptions.status, 'PENDING_PAYMENT')))
      .limit(1);

    if (pendingSub) {
      return errorResponse('You already have a pending subscription payment. Complete or cancel it first.', 409, 'PENDING_SUBSCRIPTION_EXISTS');
    }

    const now = new Date().toISOString();
    const referenceCode = `SUB-${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;

    // Atomic creation
    // NOTE (D1 audit): D1 has no real BEGIN/COMMIT transactions (drizzle-d1
    // only exposes db.batch). The payment insert references newSubscription.id
    // produced by the subscription insert, so these steps are data-dependent
    // and must stay sequential; they cannot be expressed as a single db.batch.
    const result = await db.transaction(async (tx) => {
      const [newSubscription] = await tx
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

      const [payment] = await tx
        .insert(payments)
        .values({
          profileUid: token.uid,
          subscriptionId: newSubscription.id,
          paymentPurpose: 'SUBSCRIPTION',
          intendedPlanTier: planTier as 'STUDENT_PRO' | 'PREMIUM',
          intendedBillingCycle: billingCycle as 'MONTHLY' | 'YEARLY',
          amountDzd: priceDzd,
          currency: 'DZD',
          provider: 'EDAHABIA',
          externalProvider: 'CHARGILY_PAY',
          referenceCode,
          idempotencyKey,
          status: 'PENDING',
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return { newSubscription, payment };
    });

    // External checkout
    const checkout = await createExternalCheckoutSession(
      {
        referenceCode,
        profileUid: token.uid,
        paymentPurpose: 'SUBSCRIPTION',
        amountDzd: priceDzd,
        paymentMethod: 'EDAHABIA',
        intendedPlanTier: planTier as 'STUDENT_PRO' | 'PREMIUM',
        intendedBillingCycle: billingCycle as 'MONTHLY' | 'YEARLY',
        description: `Subscription ${planTier} ${billingCycle}`,
      },
      { env: context.env as any }
    );

    if (checkout.checkoutUrl) {
      await db
        .update(payments)
        .set({ checkoutUrl: checkout.checkoutUrl, updatedAt: new Date().toISOString() })
        .where(eq(payments.id, result.payment.id));
    }

    try {
      await db.insert(auditLogs).values({
        actorUid: token.uid,
        action: 'SUBSCRIPTION_PLAN_CHANGED',
        entityType: 'subscription',
        entityId: String(result.newSubscription.id),
        metadata: { planTier, billingCycle, priceDzd, referenceCode, paymentId: result.payment.id },
      });
    } catch {
      // ignore
    }

    return jsonResponse({
      subscription: result.newSubscription,
      payment: result.payment,
      settlementRequired: true,
      checkoutUrl: checkout.checkoutUrl,
    }, 202);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
