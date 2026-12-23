import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { payments, studentProfiles } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';
import { createExternalCheckoutSession } from '../../../src/services/paymentGateway.ts';
import crypto from 'crypto';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ amountDzd?: number; paymentMethod?: string; idempotencyKey?: string }>(context.request);

    const amountDzd = body.amountDzd;
    if (!amountDzd || amountDzd <= 0 || !Number.isInteger(amountDzd)) {
      return errorResponse('Invalid DZD top-up amount.', 400, 'INVALID_AMOUNT');
    }

    const [profile] = await db
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, token.uid))
      .limit(1);

    if (!profile) {
      return errorResponse('Student profile not found.', 404, 'PROFILE_NOT_FOUND');
    }

    const paymentMethod = body.paymentMethod || 'EDAHABIA';
    if (paymentMethod !== 'EDAHABIA' && paymentMethod !== 'CIB') {
      return errorResponse('Invalid payment method.', 400, 'INVALID_PAYMENT_METHOD');
    }

    const now = new Date().toISOString();
    const idempotencyKey = body.idempotencyKey || `topup:${token.uid}:${amountDzd}:${crypto.randomUUID()}`;
    const referenceCode = `TOPUP-${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;

    // Check idempotency
    const [existingPayment] = await db
      .select()
      .from(payments)
      .where(eq(payments.idempotencyKey, idempotencyKey))
      .limit(1);

    if (existingPayment) {
      return jsonResponse({
        idempotentReplay: true,
        settlementRequired: true,
        amountDzd: existingPayment.amountDzd,
        paymentMethod: existingPayment.provider,
        referenceCode: existingPayment.referenceCode,
        status: existingPayment.status,
        createdAt: existingPayment.createdAt,
      }, 200);
    }

    // Create durable pending payment transaction
    const [inserted] = await db
      .insert(payments)
      .values({
        profileUid: token.uid,
        paymentPurpose: 'WALLET_TOPUP',
        amountDzd,
        currency: 'DZD',
        provider: paymentMethod,
        externalProvider: 'UNCONFIGURED_GATEWAY',
        referenceCode,
        idempotencyKey,
        status: 'PENDING',
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // Attempt to create external checkout session
    const checkoutResult = await createExternalCheckoutSession(
      {
        referenceCode,
        profileUid: token.uid,
        paymentPurpose: 'WALLET_TOPUP',
        amountDzd,
        paymentMethod: paymentMethod as 'EDAHABIA' | 'CIB',
        description: `Wallet top-up ${amountDzd} DZD`,
      },
      { env: context.env as any }
    );

    if (checkoutResult.checkoutUrl) {
      // Update payment with checkout info
      await db
        .update(payments)
        .set({
          providerCheckoutId: checkoutResult.checkoutId,
          checkoutUrl: checkoutResult.checkoutUrl,
          externalProvider: checkoutResult.externalProvider,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(payments.id, inserted.id));
    }

    return jsonResponse({
      idempotentReplay: false,
      settlementRequired: true,
      amountDzd,
      paymentMethod,
      referenceCode,
      status: 'PENDING',
      checkoutUrl: checkoutResult.checkoutUrl,
      createdAt: now,
    }, 202);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};