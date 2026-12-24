import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { payments, studentProfiles } from '../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';
import { createExternalCheckoutSession } from '../../../src/services/paymentGateway.ts';
import crypto from 'crypto';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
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

    // Check idempotency — scoped to authenticated user's UID
    const [existingPayment] = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.profileUid, token.uid),
          eq(payments.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);

    if (existingPayment) {
      // Verify request parameters match the original transaction
      if (existingPayment.amountDzd !== amountDzd) {
        return errorResponse(
          'Idempotency key reused with different amount.',
          409,
          'IDEMPOTENCY_MISMATCH'
        );
      }
      if (existingPayment.provider !== paymentMethod) {
        return errorResponse(
          'Idempotency key reused with different payment method.',
          409,
          'IDEMPOTENCY_MISMATCH'
        );
      }
      if (existingPayment.paymentPurpose !== 'WALLET_TOPUP') {
        return errorResponse(
          'Idempotency key reused with different transaction purpose.',
          409,
          'IDEMPOTENCY_MISMATCH'
        );
      }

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

    // Duplicate prevention: check for existing PENDING WALLET_TOPUP payment
    // for the same user, amount, and payment method (when no explicit idempotency key)
    if (!body.idempotencyKey) {
      const [pendingTopup] = await db
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.profileUid, token.uid),
            eq(payments.paymentPurpose, 'WALLET_TOPUP'),
            eq(payments.amountDzd, amountDzd),
            eq(payments.provider, paymentMethod),
            eq(payments.status, 'PENDING')
          )
        )
        .limit(1);

      if (pendingTopup) {
        return jsonResponse({
          idempotentReplay: true,
          settlementRequired: true,
          amountDzd: pendingTopup.amountDzd,
          paymentMethod: pendingTopup.provider,
          referenceCode: pendingTopup.referenceCode,
          status: pendingTopup.status,
          createdAt: pendingTopup.createdAt,
        }, 200);
      }
    }

    // Create durable pending payment transaction
    let inserted: any;
    try {
      const [result] = await db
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
      inserted = result;
    } catch (insertErr: any) {
      // Unique constraint violation — concurrent request already created this payment
      // Re-fetch the existing payment for this user + key
      const [concurrent] = await db
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.profileUid, token.uid),
            eq(payments.idempotencyKey, idempotencyKey)
          )
        )
        .limit(1);

      if (concurrent) {
        // Verify parameters match
        if (concurrent.amountDzd !== amountDzd || concurrent.provider !== paymentMethod) {
          return errorResponse(
            'Idempotency key reused with different parameters.',
            409,
            'IDEMPOTENCY_MISMATCH'
          );
        }
        return jsonResponse({
          idempotentReplay: true,
          settlementRequired: true,
          amountDzd: concurrent.amountDzd,
          paymentMethod: concurrent.provider,
          referenceCode: concurrent.referenceCode,
          status: concurrent.status,
          createdAt: concurrent.createdAt,
        }, 200);
      }
      throw insertErr;
    }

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