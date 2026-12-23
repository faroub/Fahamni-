import { createD1Db, jsonResponse, errorResponse } from '../_shared.ts';
import { payments, subscriptions, walletLedgerEntries, auditLogs } from '../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';
import { verifyAndParsePaymentWebhook } from '../../../src/services/paymentGateway.ts';

const CURRENCY = 'DZD';

export const onRequestPost = async (context: any) => {
  try {
    // Read raw body for signature verification
    const rawBodyBuffer = await context.request.arrayBuffer();
    const rawBody = Buffer.from(rawBodyBuffer);

    // Convert headers to the format expected by verifyAndParsePaymentWebhook
    const headers: Record<string, string | string[] | undefined> = {};
    for (const [key, value] of context.request.headers.entries()) {
      headers[key] = value;
    }

    // Verify webhook signature and parse event
    const verification = verifyAndParsePaymentWebhook({
      rawBody,
      headers,
      nowMs: Date.now(),
      env: context.env,
    });

    if (!verification.ok) {
      const err = verification as { error: string; statusCode: number; code: string };
      return errorResponse(err.error, err.statusCode, err.code);
    }

    const event = verification.event;
    const db = await createD1Db(context.env);

    // Match payment to existing server-created pending transaction
    const [existingPayment] = await db
      .select()
      .from(payments)
      .where(eq(payments.referenceCode, event.referenceCode))
      .limit(1);

    if (!existingPayment) {
      return errorResponse('Unknown payment reference.', 404, 'UNKNOWN_REFERENCE');
    }

    // Idempotency: if already settled, return success without re-processing
    if (existingPayment.status === 'COMPLETED') {
      return jsonResponse({
        ok: true,
        idempotentReplay: true,
        referenceCode: event.referenceCode,
        status: 'COMPLETED',
      });
    }

    // Idempotency: if already failed/cancelled, don't re-process
    if (existingPayment.status === 'FAILED' || existingPayment.status === 'CANCELLED') {
      return jsonResponse({
        ok: true,
        idempotentReplay: true,
        referenceCode: event.referenceCode,
        status: existingPayment.status,
      });
    }

    // Validate customer identity
    if (existingPayment.profileUid !== event.customerUid) {
      return errorResponse('Customer identity mismatch.', 403, 'CUSTOMER_MISMATCH');
    }

    // Validate amount (prevent overpayment/underpayment)
    if (existingPayment.amountDzd !== event.amountDzd) {
      return errorResponse('Amount mismatch.', 400, 'AMOUNT_MISMATCH');
    }

    // Validate currency
    if (event.currency.toUpperCase() !== CURRENCY) {
      return errorResponse('Currency mismatch.', 400, 'CURRENCY_MISMATCH');
    }

    // Validate intended plan tier matches (for subscriptions)
    if (existingPayment.intendedPlanTier !== (event.intendedPlanTier ?? null)) {
      return errorResponse('Plan tier mismatch.', 400, 'PLAN_MISMATCH');
    }

    // Validate intended billing cycle matches (for subscriptions)
    if (existingPayment.intendedBillingCycle !== (event.intendedBillingCycle ?? null)) {
      return errorResponse('Billing cycle mismatch.', 400, 'BILLING_CYCLE_MISMATCH');
    }

    const now = new Date().toISOString();

    // Process based on verified status using D1 transaction
    if (event.verifiedStatus === 'COMPLETED') {
      try {
        await db.transaction(async (tx) => {
          // Conditional payment state transition: only update if currently PENDING
          // This prevents concurrent webhooks from both succeeding
          const updateResult = await tx
            .update(payments)
            .set({
              status: 'COMPLETED',
              providerCheckoutId: event.providerCheckoutId ?? existingPayment.providerCheckoutId,
              providerTransactionId: event.providerTransactionId ?? existingPayment.providerTransactionId,
              settledAt: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(payments.id, existingPayment.id),
                eq(payments.status, 'PENDING')
              )
            )
            .returning();

          // If no rows updated, payment was already settled by another request
          if (updateResult.length === 0) {
            // Re-check status
            const [current] = await tx
              .select()
              .from(payments)
              .where(eq(payments.id, existingPayment.id))
              .limit(1);

            if (current?.status === 'COMPLETED') {
              // Already settled by concurrent request — idempotent success
              return;
            }
            throw new Error('Payment state transition failed — payment not in PENDING state.');
          }

          // Activate entitlement based on payment purpose
          if (existingPayment.paymentPurpose === 'SUBSCRIPTION') {
            // Create or update subscription
            const [existingSub] = await tx
              .select()
              .from(subscriptions)
              .where(eq(subscriptions.profileUid, existingPayment.profileUid))
              .limit(1);

            if (existingSub) {
              await tx
                .update(subscriptions)
                .set({
                  planTier: event.intendedPlanTier ?? existingSub.planTier,
                  billingCycle: event.intendedBillingCycle ?? existingSub.billingCycle,
                  status: 'ACTIVE',
                  priceDzd: existingPayment.amountDzd,
                  updatedAt: now,
                })
                .where(eq(subscriptions.id, existingSub.id));
            } else {
              await tx.insert(subscriptions).values({
                profileUid: existingPayment.profileUid,
                planTier: event.intendedPlanTier ?? 'STUDENT_PRO',
                billingCycle: event.intendedBillingCycle ?? 'MONTHLY',
                status: 'ACTIVE',
                priceDzd: existingPayment.amountDzd,
                updatedAt: now,
              });
            }
          } else if (existingPayment.paymentPurpose === 'WALLET_TOPUP') {
            // Credit wallet — compute current balance
            const existingEntries = await tx
              .select()
              .from(walletLedgerEntries)
              .where(eq(walletLedgerEntries.profileUid, existingPayment.profileUid));

            const balanceBefore = existingEntries.reduce(
              (sum: number, e: any) => sum + (e.deltaDzd ?? 0),
              0
            );
            const balanceAfter = balanceBefore + existingPayment.amountDzd;

            // Use unique idempotency key for payment-to-ledger (database-enforced)
            const ledgerIdempotencyKey = `wallet-topup:${event.referenceCode}`;

            await tx.insert(walletLedgerEntries).values({
              profileUid: existingPayment.profileUid,
              paymentId: existingPayment.id,
              entryType: 'TOPUP_CREDIT',
              deltaDzd: existingPayment.amountDzd,
              balanceBeforeDzd: balanceBefore,
              balanceAfterDzd: balanceAfter,
              currency: 'DZD',
              referenceCode: event.referenceCode,
              idempotencyKey: ledgerIdempotencyKey,
              metadataJson: {
                paymentPurpose: 'WALLET_TOPUP',
                provider: event.provider,
              },
            });
          }

          // Audit log within transaction
          await tx.insert(auditLogs).values({
            actorUid: event.customerUid,
            action: 'PAYMENT_SETTLED',
            entityType: 'payment',
            entityId: String(existingPayment.id),
            metadata: {
              referenceCode: event.referenceCode,
              amountDzd: event.amountDzd,
              currency: event.currency,
              purpose: existingPayment.paymentPurpose,
              provider: event.provider,
              eventId: event.eventId,
            },
          });
        });
      } catch (txErr: any) {
        // Transaction failed — payment NOT marked as completed
        // Return error so caller can retry
        return errorResponse(
          'Settlement failed. Payment remains pending. Retry is safe.',
          500,
          'SETTLEMENT_FAILED'
        );
      }
    } else if (event.verifiedStatus === 'FAILED') {
      // Failed payment: update status only if currently PENDING
      await db
        .update(payments)
        .set({
          status: 'FAILED',
          failureReason: event.failureReason,
          updatedAt: now,
        })
        .where(
          and(
            eq(payments.id, existingPayment.id),
            eq(payments.status, 'PENDING')
          )
        );

      try {
        await db.insert(auditLogs).values({
          actorUid: event.customerUid,
          action: 'PAYMENT_FAILED',
          entityType: 'payment',
          entityId: String(existingPayment.id),
          metadata: {
            referenceCode: event.referenceCode,
            failureReason: event.failureReason,
            provider: event.provider,
            eventId: event.eventId,
          },
        });
      } catch {
        // Audit logging should not fail the request
      }
    } else if (event.verifiedStatus === 'CANCELLED') {
      // Cancelled payment: update status only if currently PENDING
      await db
        .update(payments)
        .set({
          status: 'CANCELLED',
          failureReason: event.failureReason,
          updatedAt: now,
        })
        .where(
          and(
            eq(payments.id, existingPayment.id),
            eq(payments.status, 'PENDING')
          )
        );

      try {
        await db.insert(auditLogs).values({
          actorUid: event.customerUid,
          action: 'PAYMENT_CANCELLED',
          entityType: 'payment',
          entityId: String(existingPayment.id),
          metadata: {
            referenceCode: event.referenceCode,
            provider: event.provider,
            eventId: event.eventId,
          },
        });
      } catch {
        // Audit logging should not fail the request
      }
    }

    return jsonResponse({
      ok: true,
      referenceCode: event.referenceCode,
      status: event.verifiedStatus === 'COMPLETED' ? 'COMPLETED' : event.verifiedStatus,
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};