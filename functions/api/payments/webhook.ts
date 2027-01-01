import { createD1Db, jsonResponse, errorResponse } from '../_shared.ts';
import type { D1Database } from '../_shared.ts';
import { payments, subscriptions, walletLedgerEntries, auditLogs, paymentWebhookEvents } from '../../../src/db/schema.d1.ts';
import { eq, and, sql } from 'drizzle-orm';
import { verifyAndParsePaymentWebhook } from '../../../src/services/paymentGateway.ts';

interface Env {
  DB: D1Database;
  CHARGILY_WEBHOOK_SECRET?: string;
  [key: string]: unknown;
}

const CURRENCY = 'DZD';

type ClaimResult = { acquired: true; isNew: boolean } | { acquired: false; status: string; referenceCode: string | null };

interface WebhookEventLike {
  provider: string;
  eventId: string;
  eventType: string;
  referenceCode?: string | null;
  signatureHash: string;
  payloadSha256: string;
}

const EVENT_CLAIM_TIMEOUT_MS = 120_000;

// Subscription period length by billing cycle, matching src/db/subscriptions.ts:
// MONTHLY => 30 days, YEARLY => 365 days.
const SUBSCRIPTION_PERIOD_DAYS: Record<string, number> = { MONTHLY: 30, YEARLY: 365 };

function computeSubscriptionPeriodEnd(billingCycle: string, nowMs: number): string {
  const periodDays = SUBSCRIPTION_PERIOD_DAYS[billingCycle] ?? SUBSCRIPTION_PERIOD_DAYS.MONTHLY;
  return new Date(nowMs + periodDays * 24 * 60 * 60 * 1000).toISOString();
}

async function claimEvent(env: Env, event: WebhookEventLike): Promise<ClaimResult> {
  const now = new Date().toISOString();
  const insert = env.DB.prepare(
    `INSERT INTO payment_webhook_events
       (provider, event_id, event_type, reference_code, signature_hash, payload_sha256, processing_status, received_at)
     VALUES (?, ?, ?, ?, ?, ?, 'PROCESSING', ?)`
  ).bind(
    event.provider,
    event.eventId,
    event.eventType,
    event.referenceCode ?? null,
    event.signatureHash,
    event.payloadSha256,
    now
  );

  try {
    const res = await insert.run();
    return { acquired: true, isNew: true };
  } catch (err: unknown) {
    const msg = String((err as { message?: string })?.message || '');
    if (!msg.includes('UNIQUE') && !msg.includes('constraint')) {
      throw err;
    }
    const existing = await env.DB
      .prepare('SELECT processing_status, reference_code, received_at FROM payment_webhook_events WHERE provider = ? AND event_id = ?')
      .bind(event.provider, event.eventId)
      .first() as { processing_status: string; reference_code: string | null; received_at: string } | undefined;

    if (!existing) {
      // Insert lost a race to a concurrent delete/recreate; retry claim once.
      const retry = await insert.run();
      if (retry) return { acquired: true, isNew: false };
      throw err;
    }

    if (existing.processing_status === 'PROCESSED' || existing.processing_status === 'IGNORED_DUPLICATE') {
      return { acquired: false, status: existing.processing_status, referenceCode: existing.reference_code };
    }
    if (existing.processing_status === 'REJECTED') {
      return { acquired: false, status: existing.processing_status, referenceCode: existing.reference_code };
    }
    if (existing.processing_status === 'PROCESSING' || existing.processing_status === 'RECEIVED') {
      const ageMs = Date.now() - new Date(existing.received_at).getTime();
      if (Number.isFinite(ageMs) && ageMs < EVENT_CLAIM_TIMEOUT_MS) {
        return { acquired: false, status: existing.processing_status, referenceCode: existing.reference_code };
      }
      // Recover stale in-flight/processing event (conditional on the received_at we read).
      const upd = await env.DB
        .prepare("UPDATE payment_webhook_events SET processing_status = 'PROCESSING', received_at = ? WHERE provider = ? AND event_id = ? AND processing_status IN ('PROCESSING','RECEIVED') AND received_at = ?")
        .bind(now, event.provider, event.eventId, existing.received_at)
        .run();
      const changes = (upd as { meta?: { changes?: number } })?.meta?.changes ?? 0;
      if (changes === 1) {
        return { acquired: true, isNew: false };
      }
      // Lost the race; re-read current status.
      const current = await env.DB
        .prepare('SELECT processing_status, reference_code FROM payment_webhook_events WHERE provider = ? AND event_id = ?')
        .bind(event.provider, event.eventId)
        .first() as { processing_status: string; reference_code: string | null } | undefined;
      return { acquired: false, status: current?.processing_status ?? existing.processing_status, referenceCode: current?.reference_code ?? existing.reference_code };
    }
    return { acquired: false, status: existing.processing_status, referenceCode: existing.reference_code };
  }
}

export const onRequestPost = async (context: { request: Request; env: Env }) => {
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
      env: context.env as unknown as Record<string, string>,
    });

    if (!verification.ok) {
      const err = verification as { error: string; statusCode: number; code: string };
      return errorResponse(err.error, err.statusCode, err.code);
    }

    const event = verification.event;
    const db = await createD1Db(context.env);

    // Replay protection at webhook event level: record this event, reject if already processed
    const [existingEvent] = await db
      .select()
      .from(paymentWebhookEvents)
      .where(eq(paymentWebhookEvents.eventId, event.eventId))
      .limit(1);

    if (existingEvent) {
      if (existingEvent.processingStatus === 'PROCESSED') {
        // Already fully processed — return idempotent success
        return jsonResponse({
          ok: true,
          idempotentReplay: true,
          referenceCode: event.referenceCode,
          status: existingEvent.processingStatus === 'PROCESSED' ? 'COMPLETED' : existingEvent.processingStatus,
        });
      }
      if (existingEvent.processingStatus === 'REJECTED') {
        return errorResponse('Webhook event previously rejected.', 400, 'WEBHOOK_EVENT_REJECTED');
      }
      if (existingEvent.processingStatus === 'IGNORED_DUPLICATE') {
        return jsonResponse({
          ok: true,
          idempotentReplay: true,
          referenceCode: event.referenceCode,
          status: 'COMPLETED',
        });
      }
    }

    // Atomic claim: insert with PROCESSING; concurrent duplicates cannot both acquire.
    const claim = await claimEvent(context.env, event);
    if (!claim.acquired) {
      const claimStatus = (claim as { acquired: false; status: string; referenceCode: string | null }).status;
      const claimRef = (claim as { acquired: false; status: string; referenceCode: string | null }).referenceCode;
      if (claimStatus === 'PROCESSED') {
        return jsonResponse({ ok: true, idempotentReplay: true, referenceCode: event.referenceCode, status: 'COMPLETED' });
      }
      if (claimStatus === 'IGNORED_DUPLICATE') {
        return jsonResponse({ ok: true, idempotentReplay: true, referenceCode: event.referenceCode, status: 'COMPLETED' });
      }
      if (claimStatus === 'REJECTED') {
        return errorResponse('Webhook event previously rejected.', 400, 'WEBHOOK_EVENT_REJECTED');
      }
      return jsonResponse({ ok: true, processing: true, status: claimStatus, referenceCode: event.referenceCode }, 202);
    }

    // Match payment to existing server-created pending transaction
    const [existingPayment] = await db
      .select()
      .from(payments)
      .where(eq(payments.referenceCode, event.referenceCode))
      .limit(1);

    if (!existingPayment) {
      await db
        .update(paymentWebhookEvents)
        .set({ processingStatus: 'REJECTED', errorMessage: 'Unknown payment reference.', processedAt: new Date().toISOString() })
        .where(eq(paymentWebhookEvents.eventId, event.eventId));
      return errorResponse('Unknown payment reference.', 404, 'UNKNOWN_REFERENCE');
    }

    // Idempotency: if already settled, return success without re-processing
    if (existingPayment.status === 'COMPLETED') {
      await db
        .update(paymentWebhookEvents)
        .set({ processingStatus: 'IGNORED_DUPLICATE', processedAt: new Date().toISOString() })
        .where(eq(paymentWebhookEvents.eventId, event.eventId));
      return jsonResponse({
        ok: true,
        idempotentReplay: true,
        referenceCode: event.referenceCode,
        status: 'COMPLETED',
      });
    }

    // Idempotency: if already failed/cancelled, don't re-process
    if (existingPayment.status === 'FAILED' || existingPayment.status === 'CANCELLED') {
      await db
        .update(paymentWebhookEvents)
        .set({ processingStatus: 'IGNORED_DUPLICATE', processedAt: new Date().toISOString() })
        .where(eq(paymentWebhookEvents.eventId, event.eventId));
      return jsonResponse({
        ok: true,
        idempotentReplay: true,
        referenceCode: event.referenceCode,
        status: existingPayment.status,
      });
    }

    // Validate customer identity
    if (existingPayment.profileUid !== event.customerUid) {
      await db
        .update(paymentWebhookEvents)
        .set({ processingStatus: 'REJECTED', errorMessage: 'Customer identity mismatch.', processedAt: new Date().toISOString() })
        .where(eq(paymentWebhookEvents.eventId, event.eventId));
      return errorResponse('Customer identity mismatch.', 403, 'CUSTOMER_MISMATCH');
    }

    // Validate amount (prevent overpayment/underpayment)
    if (existingPayment.amountDzd !== event.amountDzd) {
      await db
        .update(paymentWebhookEvents)
        .set({ processingStatus: 'REJECTED', errorMessage: 'Amount mismatch.', processedAt: new Date().toISOString() })
        .where(eq(paymentWebhookEvents.eventId, event.eventId));
      return errorResponse('Amount mismatch.', 400, 'AMOUNT_MISMATCH');
    }

    // Validate currency
    if (event.currency.toUpperCase() !== CURRENCY) {
      await db
        .update(paymentWebhookEvents)
        .set({ processingStatus: 'REJECTED', errorMessage: 'Currency mismatch.', processedAt: new Date().toISOString() })
        .where(eq(paymentWebhookEvents.eventId, event.eventId));
      return errorResponse('Currency mismatch.', 400, 'CURRENCY_MISMATCH');
    }

    // Validate intended plan tier matches (for subscriptions)
    if (existingPayment.intendedPlanTier !== (event.intendedPlanTier ?? null)) {
      await db
        .update(paymentWebhookEvents)
        .set({ processingStatus: 'REJECTED', errorMessage: 'Plan tier mismatch.', processedAt: new Date().toISOString() })
        .where(eq(paymentWebhookEvents.eventId, event.eventId));
      return errorResponse('Plan tier mismatch.', 400, 'PLAN_MISMATCH');
    }

    // Validate intended billing cycle matches (for subscriptions)
    if (existingPayment.intendedBillingCycle !== (event.intendedBillingCycle ?? null)) {
      await db
        .update(paymentWebhookEvents)
        .set({ processingStatus: 'REJECTED', errorMessage: 'Billing cycle mismatch.', processedAt: new Date().toISOString() })
        .where(eq(paymentWebhookEvents.eventId, event.eventId));
      return errorResponse('Billing cycle mismatch.', 400, 'BILLING_CYCLE_MISMATCH');
    }

    const now = new Date().toISOString();

    // NOTE (D1 transaction audit): Cloudflare D1 has no real BEGIN/COMMIT
    // transactions (drizzle-d1 exposes db.batch, not serializable isolation).
    // These steps are conditional read-then-write state transitions (payment
    // status, subscription activation, ledger credits) that depend on prior
    // results, so they must stay sequential and cannot be collapsed into one
    // db.batch. On failure the claim is dropped (see catch below) so the
    // provider can retry; REJECTED is reserved for validation failures.
    // Process based on verified status using D1 transaction
    if (event.verifiedStatus === 'COMPLETED') {
      try {
        await db.transaction(async (tx) => {
          // Conditional payment state transition: only update if currently PENDING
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
            const [current] = await tx
              .select()
              .from(payments)
              .where(eq(payments.id, existingPayment.id))
              .limit(1);

            if (current?.status === 'COMPLETED') {
              await tx
                .update(paymentWebhookEvents)
                .set({ processingStatus: 'IGNORED_DUPLICATE', processedAt: now })
                .where(eq(paymentWebhookEvents.eventId, event.eventId));
              return;
            }
            throw new Error('Payment state transition failed — payment not in PENDING state.');
          }

          // Activate entitlement based on payment purpose
          if (existingPayment.paymentPurpose === 'SUBSCRIPTION') {
            const [existingSub] = await tx
              .select()
              .from(subscriptions)
              .where(eq(subscriptions.profileUid, existingPayment.profileUid))
              .limit(1);

            const effectiveBillingCycle = (
              event.intendedBillingCycle ?? existingSub?.billingCycle ?? 'MONTHLY'
            ) as 'MONTHLY' | 'YEARLY';
            const periodEnd = computeSubscriptionPeriodEnd(effectiveBillingCycle, Date.now());

            if (existingSub) {
              await tx
                .update(subscriptions)
                .set({
                  planTier: event.intendedPlanTier ?? existingSub.planTier,
                  billingCycle: event.intendedBillingCycle ?? existingSub.billingCycle,
                  status: 'ACTIVE',
                  currentPeriodStart: now,
                  currentPeriodEnd: periodEnd,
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
                currentPeriodStart: now,
                currentPeriodEnd: periodEnd,
                priceDzd: existingPayment.amountDzd,
                updatedAt: now,
              });
            }
          } else if (existingPayment.paymentPurpose === 'WALLET_TOPUP') {
            const ledgerIdempotencyKey = `wallet-topup:${event.referenceCode}`;

            // Idempotency: skip if this top-up was already credited to the ledger.
            const [existingLedger] = await tx
              .select()
              .from(walletLedgerEntries)
              .where(eq(walletLedgerEntries.idempotencyKey, ledgerIdempotencyKey))
              .limit(1);

            if (!existingLedger) {
              // Atomic: compute balanceBefore/balanceAfter from the latest ledger
              // entry for this profile inside the same statement, so concurrent
              // top-ups cannot record divergent balances. Falls back to 0 when the
              // user has no prior entries. The WHERE NOT EXISTS guard re-checks
              // idempotency so a retry credits at most once.
              await tx.run(sql`INSERT INTO wallet_ledger_entries
                 (profile_uid, payment_id, entry_type, delta_dzd, balance_before_dzd, balance_after_dzd, currency, reference_code, idempotency_key, metadata_json, created_at)
               SELECT
                 ${existingPayment.profileUid}, ${existingPayment.id}, 'TOPUP_CREDIT', ${existingPayment.amountDzd},
                 COALESCE((SELECT balance_after_dzd FROM wallet_ledger_entries WHERE profile_uid = ${existingPayment.profileUid} ORDER BY id DESC LIMIT 1), 0),
                 COALESCE((SELECT balance_after_dzd FROM wallet_ledger_entries WHERE profile_uid = ${existingPayment.profileUid} ORDER BY id DESC LIMIT 1), 0) + ${existingPayment.amountDzd},
                 'DZD', ${event.referenceCode}, ${JSON.stringify({ paymentPurpose: 'WALLET_TOPUP', provider: event.provider })}, datetime('now')
               WHERE NOT EXISTS (SELECT 1 FROM wallet_ledger_entries WHERE idempotency_key = ${ledgerIdempotencyKey})`);
            }
          }

          // Record webhook event as PROCESSED within transaction
          await tx
            .update(paymentWebhookEvents)
            .set({ processingStatus: 'PROCESSED', processedAt: now })
            .where(eq(paymentWebhookEvents.eventId, event.eventId));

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
      } catch (txErr: unknown) {
        // Transient settlement failure: do NOT mark the event REJECTED (that is
        // permanent and blocks retries). Drop the claim so a redelivery re-acquires
        // and re-runs settlement, and return 500 so the provider retries.
        await db
          .delete(paymentWebhookEvents)
          .where(eq(paymentWebhookEvents.eventId, event.eventId))
          .catch(() => {});
        return errorResponse(
          'Settlement failed. Payment remains pending. Retry is safe.',
          500,
          'SETTLEMENT_FAILED'
        );
      }
    } else if (event.verifiedStatus === 'FAILED') {
      try {
        await db.transaction(async (tx) => {
          const updateResult = await tx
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
            )
            .returning();

          if (updateResult.length === 0) {
            const [current] = await tx
              .select()
              .from(payments)
              .where(eq(payments.id, existingPayment.id))
              .limit(1);

            if (current?.status === 'FAILED' || current?.status === 'CANCELLED' || current?.status === 'COMPLETED') {
              await tx
                .update(paymentWebhookEvents)
                .set({ processingStatus: 'IGNORED_DUPLICATE', processedAt: now })
                .where(eq(paymentWebhookEvents.eventId, event.eventId));
              return;
            }
            throw new Error('Payment state transition failed — payment not in PENDING state.');
          }

          await tx
            .update(paymentWebhookEvents)
            .set({ processingStatus: 'PROCESSED', processedAt: now })
            .where(eq(paymentWebhookEvents.eventId, event.eventId));

          await tx.insert(auditLogs).values({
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
        });
      } catch (txErr: unknown) {
        // Transient settlement failure: drop the claim so a redelivery can retry,
        // and return 500 so the provider retries. REJECTED is reserved for
        // validation failures (unknown reference, amount/customer mismatch, etc.).
        await db
          .delete(paymentWebhookEvents)
          .where(eq(paymentWebhookEvents.eventId, event.eventId))
          .catch(() => {});
        return errorResponse(
          'Payment status update failed. Retry is safe.',
          500,
          'SETTLEMENT_FAILED'
        );
      }
    } else if (event.verifiedStatus === 'CANCELLED') {
      try {
        await db.transaction(async (tx) => {
          const updateResult = await tx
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
            )
            .returning();

          if (updateResult.length === 0) {
            const [current] = await tx
              .select()
              .from(payments)
              .where(eq(payments.id, existingPayment.id))
              .limit(1);

            if (current?.status === 'FAILED' || current?.status === 'CANCELLED' || current?.status === 'COMPLETED') {
              await tx
                .update(paymentWebhookEvents)
                .set({ processingStatus: 'IGNORED_DUPLICATE', processedAt: now })
                .where(eq(paymentWebhookEvents.eventId, event.eventId));
              return;
            }
            throw new Error('Payment state transition failed — payment not in PENDING state.');
          }

          await tx
            .update(paymentWebhookEvents)
            .set({ processingStatus: 'PROCESSED', processedAt: now })
            .where(eq(paymentWebhookEvents.eventId, event.eventId));

          await tx.insert(auditLogs).values({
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
        });
      } catch (txErr: unknown) {
        // Transient settlement failure: drop the claim so a redelivery can retry,
        // and return 500 so the provider retries. REJECTED is reserved for
        // validation failures (unknown reference, amount/customer mismatch, etc.).
        await db
          .delete(paymentWebhookEvents)
          .where(eq(paymentWebhookEvents.eventId, event.eventId))
          .catch(() => {});
        return errorResponse(
          'Payment status update failed. Retry is safe.',
          500,
          'SETTLEMENT_FAILED'
        );
      }
    }

    return jsonResponse({
      ok: true,
      referenceCode: event.referenceCode,
      status: event.verifiedStatus === 'COMPLETED' ? 'COMPLETED' : event.verifiedStatus,
    });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string; code?: string; stack?: string };
    if (e.status) {
      return errorResponse(e.message ?? 'Error', e.status, e.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};