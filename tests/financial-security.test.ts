import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  checkPostgresPreflight,
  ensureQaEnvironmentDefaults,
  initializeQaEnvironmentAndPreflight,
  resolveIsolatedTestDbName,
  setupIsolatedQaDatabase,
} from '../scripts/qa-db-setup.ts';

// Set explicit QA environment defaults before src/db/index.ts initializes database pool
ensureQaEnvironmentDefaults();

import { db } from '../src/db/index.ts';
import {
  auditLogs,
  payments,
  paymentWebhookEvents,
  profiles,
  studentProfiles,
  subscriptions,
  walletLedgerEntries,
} from '../src/db/schema.ts';
import {
  cancelPendingPayment,
  expireStalePendingPayments,
  FinancialError,
  initiateWalletTopUp,
  requestSubscriptionPlanChange,
  settleVerifiedPaymentEvent,
  validateDzdAmount,
} from '../src/db/subscriptions.ts';
import {
  computeChargilyWebhookSignature,
  computeTimestampedWebhookSignature,
  createExternalCheckoutSession,
  getPaymentProviderStatus,
  mapPaymentMethodToChargily,
  validateChargilyApiEndpoint,
  validateChargilyCheckoutUrl,
  validatePaymentGatewayConfig,
  verifyAndParsePaymentWebhook,
} from '../src/services/paymentGateway.ts';
import { changeSubscriptionSchema, topUpWalletSchema } from '../src/routes/apiSchemas.ts';
import { validateStartupEnvironment } from '../src/lib/envConfig.ts';

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];
const trackedUids = new Set<string>();

async function runTest(name: string, fn: () => Promise<string>) {
  try {
    const details = await fn();
    results.push({ name, passed: true, details });
    console.log(`PASS: ${name} — ${details}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, details: msg });
    console.error(`FAIL: ${name} — ${msg}`);
    throw err;
  }
}

async function createEphemeralStudent(initialCreditsDzd: number) {
  const uid = `fin-test-${crypto.randomUUID()}`;
  const email = `${uid}@fahamni.test`;

  trackedUids.add(uid);

  await db.insert(profiles).values({
    uid,
    email,
    fullName: 'Financial Security Test Student',
    role: 'STUDENT',
    isActive: true,
  });

  await db.insert(studentProfiles).values({
    profileUid: uid,
    creditsDzd: initialCreditsDzd,
    planTier: 'FREE',
  });

  return uid;
}

async function cleanupEphemeralStudents(uids: string[]) {
  if (uids.length === 0) return;

  // Delete dependent rows in FK-safe order (wallet_ledger_entries has ON DELETE RESTRICT on payment_id)
  const testPayments = await db
    .select({ id: payments.id, referenceCode: payments.referenceCode })
    .from(payments)
    .where(inArray(payments.profileUid, uids));

  const paymentIds = testPayments.map((p) => p.id);
  const refCodes = testPayments.map((p) => p.referenceCode);

  if (paymentIds.length > 0) {
    await db
      .delete(paymentWebhookEvents)
      .where(inArray(paymentWebhookEvents.paymentId, paymentIds));
  }
  if (refCodes.length > 0) {
    await db
      .delete(paymentWebhookEvents)
      .where(inArray(paymentWebhookEvents.referenceCode, refCodes));
  }

  await db
    .delete(walletLedgerEntries)
    .where(inArray(walletLedgerEntries.profileUid, uids));

  await db.delete(auditLogs).where(inArray(auditLogs.actorUid, uids));
  await db.delete(payments).where(inArray(payments.profileUid, uids));
  await db.delete(subscriptions).where(inArray(subscriptions.profileUid, uids));
  await db.delete(studentProfiles).where(inArray(studentProfiles.profileUid, uids));
  await db.delete(profiles).where(inArray(profiles.uid, uids));
}

async function main() {
  await initializeQaEnvironmentAndPreflight();
  await setupIsolatedQaDatabase();
  const origPaymentSecret = process.env.PAYMENT_WEBHOOK_SECRET;
  const origChargilySecret = process.env.CHARGILY_WEBHOOK_SECRET;
  const origChargilyKey = process.env.CHARGILY_API_KEY;
  const origChargilyMode = process.env.CHARGILY_MODE;
  const origAppUrl = process.env.APP_URL;

  try {
    // Ensure clean unconfigured provider state initially
    delete process.env.PAYMENT_WEBHOOK_SECRET;
    delete process.env.CHARGILY_WEBHOOK_SECRET;
    delete process.env.CHARGILY_API_KEY;
    delete process.env.CHARGILY_MODE;

    // ------------------------------------------------------------------
    // 1. Unverified payment attempts (no provider configured)
    // ------------------------------------------------------------------
    await runTest('1. Unverified external subscription & wallet top-up stay PENDING', async () => {
      const uid = await createEphemeralStudent(1000);

      const subRes = await requestSubscriptionPlanChange({
        uid,
        planTier: 'PREMIUM',
        billingCycle: 'MONTHLY',
        paymentMethod: 'EDAHABIA',
        idempotencyKey: `unverified-sub-${crypto.randomUUID()}`,
      });

      assert.equal(subRes.status, 'PENDING_PAYMENT');
      assert.equal(subRes.settlementRequired, true);
      assert.equal(subRes.providerConfigured, false);
      assert.equal(subRes.payment?.status, 'PENDING');
      assert.equal(subRes.subscription?.status, 'PENDING_PAYMENT');

      const [profileAfterSub] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profileAfterSub.planTier, 'FREE', 'Paid tier must NOT activate before settlement');

      const topUpRes = await initiateWalletTopUp({
        uid,
        amountDzd: 5000,
        paymentMethod: 'CIB',
        idempotencyKey: `unverified-topup-${crypto.randomUUID()}`,
      });

      assert.equal(topUpRes.status, 'PENDING');
      assert.equal(topUpRes.settlementRequired, true);
      assert.equal(topUpRes.payment.status, 'PENDING');
      assert.equal(topUpRes.creditsDzd, 1000);

      const [profileAfterTopUp] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profileAfterTopUp.creditsDzd, 1000, 'Wallet balance must NOT increase before settlement');

      const ledgerRows = await db
        .select()
        .from(walletLedgerEntries)
        .where(eq(walletLedgerEntries.profileUid, uid));
      assert.equal(ledgerRows.length, 0, 'No ledger credit allowed for unverified top-up');

      // Also verify webhook fails closed with 503 when unconfigured
      const unconfiguredCheck = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(JSON.stringify({ eventId: 'evt_unconfigured' })),
        headers: {},
      });
      assert.equal(unconfiguredCheck.ok, false);
      if (!unconfiguredCheck.ok) {
        assert.equal(unconfiguredCheck.statusCode, 503);
      }

      return 'External PREMIUM & 5000 DZD top-up stayed PENDING; planTier=FREE, creditsDzd=1000, unconfigured webhook=503';
    });

    // ------------------------------------------------------------------
    // 2. FREE_TIER attempting to activate PREMIUM & STUDENT_PRO
    // ------------------------------------------------------------------
    await runTest('2. FREE_TIER attempting to activate PREMIUM / STUDENT_PRO is rejected', async () => {
      const uid = await createEphemeralStudent(0);

      await assert.rejects(
        () =>
          requestSubscriptionPlanChange({
            uid,
            planTier: 'PREMIUM',
            billingCycle: 'YEARLY',
            paymentMethod: 'FREE_TIER',
          }),
        (err: unknown) => {
          assert.ok(err instanceof FinancialError);
          assert.equal(err.statusCode, 400);
          assert.equal(err.code, 'FREE_TIER_NOT_ALLOWED_FOR_PAID_PLAN');
          return true;
        }
      );

      await assert.rejects(
        () =>
          requestSubscriptionPlanChange({
            uid,
            planTier: 'STUDENT_PRO',
            billingCycle: 'MONTHLY',
            paymentMethod: 'FREE_TIER',
          }),
        (err: unknown) => {
          assert.ok(err instanceof FinancialError);
          assert.equal(err.statusCode, 400);
          assert.equal(err.code, 'FREE_TIER_NOT_ALLOWED_FOR_PAID_PLAN');
          return true;
        }
      );

      const [profile] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profile.planTier, 'FREE');

      const violationLogs = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.actorUid, uid), eq(auditLogs.action, 'PAYMENT_POLICY_VIOLATION')));
      assert.equal(violationLogs.length, 2, 'Policy violations must be audit-logged');

      return 'Blocked FREE_TIER for PREMIUM & STUDENT_PRO (400) and recorded 2 PAYMENT_POLICY_VIOLATION audit logs';
    });

    // ------------------------------------------------------------------
    // 3. Forged payment confirmations (bad sig, stale ts, tampered fields)
    // ------------------------------------------------------------------
    await runTest('3. Forged webhook signatures, stale timestamps, and tampered settlement fields rejected', async () => {
      const uid = await createEphemeralStudent(500);

      const testSecret = `test-webhook-secret-${crypto.randomBytes(16).toString('hex')}`;
      process.env.PAYMENT_WEBHOOK_SECRET = testSecret;

      const subReq = await requestSubscriptionPlanChange({
        uid,
        planTier: 'PREMIUM',
        billingCycle: 'MONTHLY',
        paymentMethod: 'EDAHABIA',
      });
      const refCode = subReq.payment!.referenceCode;

      const validPayload = JSON.stringify({
        eventId: `evt-forged-${crypto.randomUUID()}`,
        eventType: 'payment.completed',
        referenceCode: refCode,
        providerTransactionId: `tx-${crypto.randomUUID()}`,
        status: 'COMPLETED',
        amountDzd: 3500,
        currency: 'DZD',
        customerUid: uid,
        intendedPlanTier: 'PREMIUM',
        intendedBillingCycle: 'MONTHLY',
      });

      const nowSec = Math.floor(Date.now() / 1000);

      // 3a. Forged signature
      const badSig = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(validPayload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(validPayload, nowSec, 'wrong-secret'),
        },
      });
      assert.equal(badSig.ok, false);
      if (!badSig.ok) assert.equal(badSig.statusCode, 401);

      // 3b. Stale timestamp (> 300s replay window)
      const staleTs = nowSec - 600;
      const staleCheck = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(validPayload),
        headers: {
          'x-fahamni-timestamp': String(staleTs),
          'x-fahamni-signature': computeTimestampedWebhookSignature(validPayload, staleTs, testSecret),
        },
      });
      assert.equal(staleCheck.ok, false);
      if (!staleCheck.ok) {
        assert.equal(staleCheck.statusCode, 401);
        assert.equal(staleCheck.code, 'EXPIRED_WEBHOOK_TIMESTAMP');
      }

      // 3c. Valid signature but tampered amount (100 DZD instead of 3500 DZD)
      const tamperedAmountPayload = JSON.stringify({
        eventId: `evt-tamper-amt-${crypto.randomUUID()}`,
        eventType: 'payment.completed',
        referenceCode: refCode,
        providerTransactionId: `tx-tamper-${crypto.randomUUID()}`,
        status: 'COMPLETED',
        amountDzd: 100,
        currency: 'DZD',
        customerUid: uid,
        intendedPlanTier: 'PREMIUM',
        intendedBillingCycle: 'MONTHLY',
      });
      const verifiedTamper = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(tamperedAmountPayload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(
            tamperedAmountPayload,
            nowSec,
            testSecret
          ),
        },
      });
      assert.equal(verifiedTamper.ok, true);
      if (verifiedTamper.ok) {
        const settleRes = await settleVerifiedPaymentEvent(verifiedTamper.event);
        assert.equal(settleRes.outcome, 'VERIFICATION_FAILED');
      }

      // 3d. Valid signature but wrong currency (USD)
      const wrongCurrencyPayload = JSON.stringify({
        eventId: `evt-tamper-cur-${crypto.randomUUID()}`,
        eventType: 'payment.completed',
        referenceCode: refCode,
        providerTransactionId: `tx-cur-${crypto.randomUUID()}`,
        status: 'COMPLETED',
        amountDzd: 3500,
        currency: 'USD',
        customerUid: uid,
        intendedPlanTier: 'PREMIUM',
        intendedBillingCycle: 'MONTHLY',
      });
      const verifiedCur = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(wrongCurrencyPayload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(
            wrongCurrencyPayload,
            nowSec,
            testSecret
          ),
        },
      });
      assert.equal(verifiedCur.ok, true);
      if (verifiedCur.ok) {
        const settleRes = await settleVerifiedPaymentEvent(verifiedCur.event);
        assert.equal(settleRes.outcome, 'VERIFICATION_FAILED');
      }

      // 3e. Valid signature but wrong customerUid
      const wrongCustomerPayload = JSON.stringify({
        eventId: `evt-tamper-cust-${crypto.randomUUID()}`,
        eventType: 'payment.completed',
        referenceCode: refCode,
        providerTransactionId: `tx-cust-${crypto.randomUUID()}`,
        status: 'COMPLETED',
        amountDzd: 3500,
        currency: 'DZD',
        customerUid: 'different-customer-uid',
        intendedPlanTier: 'PREMIUM',
        intendedBillingCycle: 'MONTHLY',
      });
      const verifiedCust = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(wrongCustomerPayload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(
            wrongCustomerPayload,
            nowSec,
            testSecret
          ),
        },
      });
      assert.equal(verifiedCust.ok, true);
      if (verifiedCust.ok) {
        const settleRes = await settleVerifiedPaymentEvent(verifiedCust.event);
        assert.equal(settleRes.outcome, 'VERIFICATION_FAILED');
      }

      // Payment must still be PENDING and user still FREE
      const [payRow] = await db.select().from(payments).where(eq(payments.referenceCode, refCode));
      const [profileRow] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(payRow.status, 'PENDING');
      assert.equal(profileRow.planTier, 'FREE');

      return 'Rejected bad HMAC (401), stale timestamp (401), amount/currency/customer tampering (VERIFICATION_FAILED); payment remained PENDING';
    });

    // ------------------------------------------------------------------
    // 4. Replayed webhook events & duplicate settlement prevention
    // ------------------------------------------------------------------
    await runTest('4. Replayed webhook events and duplicate deliveries never double-credit', async () => {
      const uid = await createEphemeralStudent(1000);

      const chargilySecret = `chargily-test-secret-${crypto.randomBytes(16).toString('hex')}`;
      delete process.env.PAYMENT_WEBHOOK_SECRET;
      process.env.CHARGILY_MODE = 'test';
      process.env.CHARGILY_API_KEY = `test_sk_replay_${crypto.randomBytes(8).toString('hex')}`;
      process.env.CHARGILY_WEBHOOK_SECRET = chargilySecret;

      const checkoutId = `chk_${crypto.randomBytes(8).toString('hex')}`;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            id: checkoutId,
            checkout_url: `https://pay.chargily.net/test/checkouts/${checkoutId}`,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      let topUp: Awaited<ReturnType<typeof initiateWalletTopUp>>;
      try {
        topUp = await initiateWalletTopUp({
          uid,
          amountDzd: 2000,
          paymentMethod: 'EDAHABIA',
        });
      } finally {
        globalThis.fetch = origFetch;
      }

      assert.equal(topUp.payment.externalProvider, 'CHARGILY_PAY');
      assert.equal(topUp.payment.providerCheckoutId, checkoutId);
      const refCode = topUp.payment.referenceCode;
      const eventId = `chg-evt-${crypto.randomUUID()}`;

      const chargilyPayload = JSON.stringify({
        id: eventId,
        type: 'checkout.paid',
        data: {
          id: checkoutId,
          amount: 2000,
          currency: 'dzd',
          status: 'paid',
          metadata: {
            referenceCode: refCode,
            customerUid: uid,
          },
        },
      });
      const sig = computeChargilyWebhookSignature(chargilyPayload, chargilySecret);

      const verified1 = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(chargilyPayload),
        headers: { signature: sig },
      });
      assert.equal(verified1.ok, true);
      if (!verified1.ok) throw new Error('Expected valid Chargily webhook');

      // First delivery settles cleanly (+2000 DZD -> 3000 DZD)
      const firstOutcome = await settleVerifiedPaymentEvent(verified1.event);
      assert.equal(firstOutcome.outcome, 'SETTLED');
      assert.equal(firstOutcome.creditsDzd, 3000);

      // Replay 1: identical eventId
      const replay1 = await settleVerifiedPaymentEvent(verified1.event);
      assert.equal(replay1.outcome, 'DUPLICATE_EVENT');
      assert.equal(replay1.replayed, true);

      // Replay 2: new eventId referencing the already-settled payment
      const replay2 = await settleVerifiedPaymentEvent({
        ...verified1.event,
        eventId: `chg-evt-dup-${crypto.randomUUID()}`,
      });
      assert.equal(replay2.outcome, 'ALREADY_SETTLED');
      assert.equal(replay2.replayed, true);

      // Replay 3: invalid transition COMPLETED -> FAILED blocked
      const invalidTrans = await settleVerifiedPaymentEvent({
        ...verified1.event,
        eventId: `chg-evt-fail-${crypto.randomUUID()}`,
        eventType: 'checkout.failed',
        verifiedStatus: 'FAILED',
      });
      assert.equal(invalidTrans.outcome, 'INVALID_TRANSITION');

      // Verify exact balance = 3000 and exactly 1 ledger entry
      const [profileRow] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profileRow.creditsDzd, 3000);

      const ledgerRows = await db
        .select()
        .from(walletLedgerEntries)
        .where(eq(walletLedgerEntries.profileUid, uid));
      assert.equal(ledgerRows.length, 1);
      assert.equal(ledgerRows[0].deltaDzd, 2000);
      assert.equal(ledgerRows[0].balanceBeforeDzd, 1000);
      assert.equal(ledgerRows[0].balanceAfterDzd, 3000);

      // Verify historical payment cannot be cancelled once COMPLETED
      await assert.rejects(
        () => cancelPendingPayment({ uid, referenceCode: refCode }),
        (err: unknown) => err instanceof FinancialError && err.statusCode === 409
      );

      // Verify historical payment referenced by ledger cannot be deleted (ON DELETE RESTRICT)
      await assert.rejects(() => db.delete(payments).where(eq(payments.id, topUp.payment.id)));

      return 'Credited +2000 DZD once (1000->3000); blocked same-event replay, second-event double credit, invalid COMPLETED->FAILED, cancel-after-settle, and historical DELETE';
    });

    // ------------------------------------------------------------------
    // 5. Duplicate top-ups (Idempotency key enforcement)
    // ------------------------------------------------------------------
    await runTest('5. Duplicate wallet top-ups enforce idempotency and detect key conflicts', async () => {
      const uid = await createEphemeralStudent(1000);

      delete process.env.CHARGILY_MODE;
      delete process.env.CHARGILY_API_KEY;
      delete process.env.CHARGILY_WEBHOOK_SECRET;

      const idemKey = `idem-topup-${crypto.randomUUID()}`;
      const first = await initiateWalletTopUp({
        uid,
        amountDzd: 1000,
        paymentMethod: 'CIB',
        idempotencyKey: idemKey,
      });
      assert.equal(first.idempotentReplay, false);

      // Duplicate retry with identical key & params
      const second = await initiateWalletTopUp({
        uid,
        amountDzd: 1000,
        paymentMethod: 'CIB',
        idempotencyKey: idemKey,
      });
      assert.equal(second.idempotentReplay, true);
      assert.equal(second.payment.id, first.payment.id);
      assert.equal(second.payment.referenceCode, first.payment.referenceCode);

      // Conflict when reusing same idempotency key for a different amount
      await assert.rejects(
        () =>
          initiateWalletTopUp({
            uid,
            amountDzd: 5000,
            paymentMethod: 'CIB',
            idempotencyKey: idemKey,
          }),
        (err: unknown) => err instanceof FinancialError && err.statusCode === 409
      );

      const allPayments = await db.select().from(payments).where(eq(payments.profileUid, uid));
      assert.equal(allPayments.length, 1);

      // Cancel PENDING payment cleanly
      const cancelled = await cancelPendingPayment({ uid, referenceCode: first.payment.referenceCode });
      assert.equal(cancelled.payment.status, 'CANCELLED');

      return 'Idempotent replay returned single PENDING payment; parameter conflict returned 409; valid PENDING->CANCELLED preserved record';
    });

    // ------------------------------------------------------------------
    // 6. Concurrent wallet spending (race condition & negative balance protection)
    // ------------------------------------------------------------------
    await runTest('6. Concurrent wallet spending prevents double-spend and negative balance', async () => {
      const uid = await createEphemeralStudent(2000); // Enough for ONLY ONE 1500 DZD Student Pro

      const concurrentAttempts = Array.from({ length: 5 }, (_, i) =>
        requestSubscriptionPlanChange({
          uid,
          planTier: 'STUDENT_PRO',
          billingCycle: 'MONTHLY',
          paymentMethod: 'WALLET_DZD',
          idempotencyKey: `concurrent-spend-${i}-${crypto.randomUUID()}`,
        })
      );

      const outcomes = await Promise.allSettled(concurrentAttempts);
      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter((o) => o.status === 'rejected');

      assert.equal(fulfilled.length, 1, `Expected exactly 1 wallet spend to succeed, got ${fulfilled.length}`);
      assert.equal(rejected.length, 4, `Expected 4 concurrent spends to fail, got ${rejected.length}`);

      const [profileRow] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profileRow.creditsDzd, 500, 'Final balance must be exactly 2000 - 1500 = 500 DZD');
      assert.equal(profileRow.planTier, 'STUDENT_PRO');

      const ledgerRows = await db
        .select()
        .from(walletLedgerEntries)
        .where(eq(walletLedgerEntries.profileUid, uid));
      assert.equal(ledgerRows.length, 1);
      assert.equal(ledgerRows[0].deltaDzd, -1500);
      assert.equal(ledgerRows[0].balanceBeforeDzd, 2000);
      assert.equal(ledgerRows[0].balanceAfterDzd, 500);

      // Direct DB constraint check: negative balance must be rejected by PostgreSQL CHECK constraint
      await assert.rejects(() =>
        db
          .update(studentProfiles)
          .set({ creditsDzd: -1 })
          .where(eq(studentProfiles.profileUid, uid))
      );

      return '5 concurrent 1500 DZD spends against 2000 DZD balance -> 1 succeeded, 4 rejected; balance=500 DZD, 1 ledger debit, DB CHECK rejects -1';
    });

    // ------------------------------------------------------------------
    // 7. Concurrent subscription changes (single ACTIVE invariant & ledger math)
    // ------------------------------------------------------------------
    await runTest('7. Concurrent subscription changes maintain single ACTIVE subscription & exact ledger math', async () => {
      const initialBalance = 5000;
      const uid = await createEphemeralStudent(initialBalance);

      const concurrentOps = [
        requestSubscriptionPlanChange({
          uid,
          planTier: 'STUDENT_PRO',
          billingCycle: 'MONTHLY',
          paymentMethod: 'WALLET_DZD',
          idempotencyKey: `conc-sub-1-${crypto.randomUUID()}`,
        }),
        requestSubscriptionPlanChange({
          uid,
          planTier: 'PREMIUM',
          billingCycle: 'MONTHLY',
          paymentMethod: 'WALLET_DZD',
          idempotencyKey: `conc-sub-2-${crypto.randomUUID()}`,
        }),
        requestSubscriptionPlanChange({
          uid,
          planTier: 'FREE',
          billingCycle: 'MONTHLY',
          paymentMethod: 'FREE_TIER',
        }),
        requestSubscriptionPlanChange({
          uid,
          planTier: 'PREMIUM',
          billingCycle: 'MONTHLY',
          paymentMethod: 'EDAHABIA',
          idempotencyKey: `conc-sub-4-${crypto.randomUUID()}`,
        }),
        requestSubscriptionPlanChange({
          uid,
          planTier: 'STUDENT_PRO',
          billingCycle: 'MONTHLY',
          paymentMethod: 'WALLET_DZD',
          idempotencyKey: `conc-sub-5-${crypto.randomUUID()}`,
        }),
      ];

      await Promise.allSettled(concurrentOps);

      const activeSubs = await db
        .select()
        .from(subscriptions)
        .where(and(eq(subscriptions.profileUid, uid), eq(subscriptions.status, 'ACTIVE')));
      assert.equal(activeSubs.length, 1, 'Must never have more than 1 ACTIVE subscription');

      const [profileRow] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(
        profileRow.planTier,
        activeSubs[0].planTier,
        'student_profiles.plan_tier must match the sole ACTIVE subscription'
      );
      assert.ok(profileRow.creditsDzd >= 0, 'Balance must never be negative');

      const [ledgerSum] = await db
        .select({ totalDelta: sql<number>`coalesce(sum(${walletLedgerEntries.deltaDzd}), 0)::int` })
        .from(walletLedgerEntries)
        .where(eq(walletLedgerEntries.profileUid, uid));

      assert.equal(
        initialBalance + Number(ledgerSum.totalDelta),
        profileRow.creditsDzd,
        'Balance must equal initial balance + sum of immutable wallet ledger entries'
      );

      return `Sole ACTIVE subscription=${activeSubs[0].planTier}; profile synced; balance=${profileRow.creditsDzd} DZD matches ledger delta ${ledgerSum.totalDelta} DZD`;
    });

    // ------------------------------------------------------------------
    // 8. Database failures during settlement (atomic rollback + clean retry)
    // ------------------------------------------------------------------
    await runTest('8. Database failure mid-settlement rolls back completely and allows clean retry', async () => {
      const uid = await createEphemeralStudent(1000);

      const secret = `rollback-secret-${crypto.randomBytes(16).toString('hex')}`;
      process.env.PAYMENT_WEBHOOK_SECRET = secret;

      const topUp = await initiateWalletTopUp({
        uid,
        amountDzd: 2000,
        paymentMethod: 'EDAHABIA',
      });
      const refCode = topUp.payment.referenceCode;
      const eventId = `evt-rollback-${crypto.randomUUID()}`;
      const nowSec = Math.floor(Date.now() / 1000);

      const payload = JSON.stringify({
        eventId,
        eventType: 'payment.completed',
        referenceCode: refCode,
        providerTransactionId: `tx-rb-${crypto.randomUUID()}`,
        status: 'COMPLETED',
        amountDzd: 2000,
        currency: 'DZD',
        customerUid: uid,
      });

      const verified = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(payload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(payload, nowSec, secret),
        },
      });
      assert.equal(verified.ok, true);
      if (!verified.ok) throw new Error('Expected valid webhook');

      // Inject DB failure inside settlement transaction before commit
      await assert.rejects(
        () =>
          settleVerifiedPaymentEvent(verified.event, {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_DB_FAILURE_BEFORE_COMMIT');
            },
          }),
        /SIMULATED_DB_FAILURE_BEFORE_COMMIT/
      );

      // Verify 100% rollback: payment still PENDING, balance still 1000, 0 ledger rows, 0 webhook event rows
      const [payAfterFail] = await db
        .select()
        .from(payments)
        .where(eq(payments.referenceCode, refCode));
      assert.equal(payAfterFail.status, 'PENDING');

      const [profileAfterFail] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profileAfterFail.creditsDzd, 1000);

      const ledgerAfterFail = await db
        .select()
        .from(walletLedgerEntries)
        .where(eq(walletLedgerEntries.profileUid, uid));
      assert.equal(ledgerAfterFail.length, 0);

      const webhookRowsAfterFail = await db
        .select()
        .from(paymentWebhookEvents)
        .where(eq(paymentWebhookEvents.eventId, eventId));
      assert.equal(webhookRowsAfterFail.length, 0, 'Webhook event row must also roll back so provider retry can succeed');

      // Now retry the exact same verified event without DB failure -> must settle cleanly!
      const retryOutcome = await settleVerifiedPaymentEvent(verified.event);
      assert.equal(retryOutcome.outcome, 'SETTLED');
      assert.equal(retryOutcome.creditsDzd, 3000);

      const [profileAfterRetry] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profileAfterRetry.creditsDzd, 3000);

      return 'Simulated mid-tx DB failure rolled back payment/balance/ledger/webhook event 100%; clean provider retry then settled +2000 DZD (1000->3000)';
    });

    // ------------------------------------------------------------------
    // 9. Outbound checkout timeout, conflicting duplicate webhook eventId & stale pending payment expiration
    // ------------------------------------------------------------------
    await runTest('9. Outbound checkout timeout, conflicting duplicate webhook eventId & stale pending payment expiration', async () => {
      const uid = await createEphemeralStudent(1000);

      // 9a. Outbound Chargily checkout timeout aborts hung fetch within bounded timeout
      process.env.CHARGILY_MODE = 'test';
      process.env.CHARGILY_API_KEY = 'test_pk_chargily_key_value_123456';
      process.env.CHARGILY_WEBHOOK_SECRET = 'test_wh_chargily_secret_value_123456';

      const hungCheckoutRes = await createExternalCheckoutSession(
        {
          referenceCode: `FAH-TIMEOUT-${crypto.randomUUID()}`,
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
          description: 'Timeout test checkout',
        },
        {
          timeoutMs: 120,
          fetchImpl: ((_url: unknown, init?: RequestInit) =>
            new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(init.signal?.reason ?? new Error('Aborted'));
              });
            })) as typeof fetch,
        }
      );

      assert.equal(hungCheckoutRes.configured, true);
      assert.equal(hungCheckoutRes.checkoutId, null);
      assert.equal(hungCheckoutRes.checkoutUrl, null);
      assert.equal(
        hungCheckoutRes.error,
        'Le service de paiement a expiré. Veuillez réessayer.'
      );

      const chargilySecret = process.env.CHARGILY_WEBHOOK_SECRET!;
      const origCheckoutId = `chk_orig_${crypto.randomBytes(6).toString('hex')}`;

      // 9b. Conflicting webhook payload on duplicate (provider, eventId) is detected & audited
      const prevFetch9b = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            id: origCheckoutId,
            checkout_url: `https://pay.chargily.net/test/checkouts/${origCheckoutId}`,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      let topUp: Awaited<ReturnType<typeof initiateWalletTopUp>>;
      try {
        topUp = await initiateWalletTopUp({
          uid,
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
        });
      } finally {
        globalThis.fetch = prevFetch9b;
      }

      const refCode = topUp.payment.referenceCode;
      const sharedEventId = `chg-conflict-${crypto.randomUUID()}`;

      const payloadOriginal = JSON.stringify({
        id: sharedEventId,
        type: 'checkout.paid',
        data: {
          id: origCheckoutId,
          amount: 1000,
          currency: 'dzd',
          status: 'paid',
          metadata: {
            referenceCode: refCode,
            customerUid: uid,
          },
        },
      });
      const verifiedOrig = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(payloadOriginal),
        headers: {
          signature: computeChargilyWebhookSignature(payloadOriginal, chargilySecret),
        },
      });
      assert.equal(verifiedOrig.ok, true);
      if (!verifiedOrig.ok) throw new Error('Expected valid original webhook');

      const settledOrig = await settleVerifiedPaymentEvent(verifiedOrig.event);
      assert.equal(settledOrig.outcome, 'SETTLED');
      assert.equal(settledOrig.creditsDzd, 2000);

      delete process.env.CHARGILY_API_KEY;
      delete process.env.CHARGILY_MODE;

      // Re-send the exact same eventId with a DIFFERENT payload (different checkout id / failure reason)
      const payloadMutated = JSON.stringify({
        id: sharedEventId,
        type: 'checkout.failed',
        data: {
          id: `chk_mutated_${crypto.randomBytes(6).toString('hex')}`,
          amount: 1000,
          currency: 'dzd',
          status: 'failed',
          failure_reason: 'Mutated conflicting payload on same eventId',
          metadata: {
            referenceCode: refCode,
            customerUid: uid,
          },
        },
      });
      const verifiedMutated = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(payloadMutated),
        headers: {
          signature: computeChargilyWebhookSignature(payloadMutated, chargilySecret),
        },
      });
      assert.equal(verifiedMutated.ok, true);
      if (!verifiedMutated.ok) throw new Error('Expected valid mutated webhook');

      const conflictOutcome = await settleVerifiedPaymentEvent(verifiedMutated.event);
      assert.equal(conflictOutcome.outcome, 'CONFLICTING_EVENT_PAYLOAD');
      assert.equal(conflictOutcome.replayed, true);

      const conflictAudits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.entityId, sharedEventId),
            eq(auditLogs.action, 'WEBHOOK_EVENT_PAYLOAD_CONFLICT')
          )
        );
      assert.equal(conflictAudits.length, 1, 'Conflicting webhook eventId payload must be audited');

      // 9c. Stale pending payment expiration transitions abandoned PENDING payment -> CANCELLED and PENDING_PAYMENT sub -> EXPIRED
      delete process.env.CHARGILY_WEBHOOK_SECRET;
      const staleSubReq = await requestSubscriptionPlanChange({
        uid,
        planTier: 'PREMIUM',
        billingCycle: 'MONTHLY',
        paymentMethod: 'CIB',
        idempotencyKey: `stale-sub-${crypto.randomUUID()}`,
      });
      const stalePayId = staleSubReq.payment!.id;
      const staleSubId = staleSubReq.subscription!.id;
      const staleRef = staleSubReq.payment!.referenceCode;

      // Backdate createdAt by 48 hours so it qualifies as stale (> 24 hours)
      const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
      await db
        .update(payments)
        .set({ createdAt: twoDaysAgo })
        .where(eq(payments.id, stalePayId));

      const expirySweep = await expireStalePendingPayments({
        maxAgeMs: 24 * 60 * 60 * 1000,
      });
      assert.ok(expirySweep.expiredPaymentCount >= 1);
      assert.ok(expirySweep.referenceCodes.includes(staleRef));

      const [expiredPayRow] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, stalePayId));
      assert.equal(expiredPayRow.status, 'CANCELLED');

      const [expiredSubRow] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, staleSubId));
      assert.equal(expiredSubRow.status, 'EXPIRED');

      // Verify already-settled payment and student's 2000 DZD wallet balance were untouched
      const [settledPayRow] = await db
        .select()
        .from(payments)
        .where(eq(payments.referenceCode, refCode));
      assert.equal(settledPayRow.status, 'COMPLETED');

      const [profileAfterSweep] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profileAfterSweep.creditsDzd, 2000);
      assert.equal(profileAfterSweep.planTier, 'FREE');

      return 'Checkout fetch timeout (120ms), conflicting duplicate eventId payload (CONFLICTING_EVENT_PAYLOAD + audited) & stale PENDING payment expiration verified';
    });

    // ------------------------------------------------------------------
    // 10. Strict Payment Provider Configuration Hardening (fail-closed)
    // ------------------------------------------------------------------
    await runTest('10. Payment provider configuration validation fails closed across all modes & runtime drift', async () => {
      const uid = await createEphemeralStudent(500);

      const baseEnv: NodeJS.ProcessEnv = {
        NODE_ENV: 'production',
        PORT: '3000',
        APP_URL: 'https://fahamni.example.dz',
        SQL_HOST: '10.0.0.5',
        SQL_USER: 'fahamni_app',
        SQL_PASSWORD: 'strong_production_password_1234',
        SQL_DB_NAME: 'fahamni_prod',
        SQL_SSL: 'require',
        GEMINI_API_KEY: 'AIzaSyProdDummyKeyForValidationOnly123456',
      };

      let fetchCalls = 0;
      const spyFetch = (async (url: string | URL | Request) => {
        fetchCalls += 1;
        const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
        const isTest = urlStr.includes('/test/api/v2/checkouts');
        return new Response(
          JSON.stringify({
            id: isTest ? 'chk_test_001' : 'chk_live_001',
            checkout_url: isTest
              ? 'https://pay.chargily.net/test/checkouts/chk_test_001'
              : 'https://pay.chargily.net/checkouts/chk_live_001',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      // 10a. Missing CHARGILY_MODE -> rejected at startup AND never defaults to live
      const missingModeEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        CHARGILY_API_KEY: 'test_sk_valid_key_1234567890',
        CHARGILY_WEBHOOK_SECRET: 'test_wh_valid_secret_1234567890',
      };
      const missingModeCheck = validatePaymentGatewayConfig(missingModeEnv);
      assert.equal(missingModeCheck.valid, false);
      assert.equal(missingModeCheck.status.configured, false);
      assert.equal(missingModeCheck.status.checkoutConfigured, false);
      assert.equal(missingModeCheck.status.mode, 'unconfigured');
      assert.ok(missingModeCheck.errors.some((e) => e.includes('CHARGILY_MODE')));
      assert.throws(
        () => validateStartupEnvironment(missingModeEnv, { requireDistIndex: false }),
        /CHARGILY_MODE/
      );

      // 10b. Invalid CHARGILY_MODE (e.g., staging, LIVE, sandbox) -> rejected & never defaults to live
      for (const badMode of ['staging', 'LIVE', 'TEST', 'sandbox', 'production', '1']) {
        const badEnv: NodeJS.ProcessEnv = {
          ...baseEnv,
          CHARGILY_MODE: badMode,
          CHARGILY_API_KEY: 'live_sk_valid_key_1234567890',
          CHARGILY_WEBHOOK_SECRET: 'live_wh_valid_secret_1234567890',
        };
        const check = validatePaymentGatewayConfig(badEnv);
        assert.equal(check.valid, false, `Mode "${badMode}" must be rejected`);
        assert.equal(check.status.mode, 'unconfigured', `Mode "${badMode}" must never default to live`);
        assert.equal(check.endpoint, null);
        assert.throws(
          () => validateStartupEnvironment(badEnv, { requireDistIndex: false }),
          /CHARGILY_MODE/
        );
      }

      // 10c. Test mode with valid credentials -> uses test endpoint, rejects live_ key & rejects prod checkout URL
      const validTestEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        CHARGILY_MODE: 'test',
        CHARGILY_API_KEY: 'test_sk_valid_key_1234567890',
        CHARGILY_WEBHOOK_SECRET: 'test_wh_valid_secret_1234567890',
      };
      const testCheck = validatePaymentGatewayConfig(validTestEnv);
      assert.equal(testCheck.valid, true);
      assert.equal(testCheck.status.mode, 'test');
      assert.equal(testCheck.status.checkoutConfigured, true);
      assert.equal(testCheck.endpoint, 'https://pay.chargily.net/test/api/v2/checkouts');
      validateStartupEnvironment(validTestEnv, { requireDistIndex: false });

      // Test mode with live_ API key MUST fail closed
      const testWithLiveKey = validatePaymentGatewayConfig({
        ...validTestEnv,
        CHARGILY_API_KEY: 'live_sk_production_secret_1234567890',
      });
      assert.equal(testWithLiveKey.valid, false);
      assert.ok(testWithLiveKey.errors.some((e) => e.includes('live-prefixed CHARGILY_API_KEY')));

      // Test mode receiving a production checkout_url MUST fail closed
      process.env.CHARGILY_MODE = 'test';
      process.env.CHARGILY_API_KEY = 'test_sk_valid_key_1234567890';
      process.env.CHARGILY_WEBHOOK_SECRET = 'test_wh_valid_secret_1234567890';
      process.env.APP_URL = 'https://fahamni.example.dz';

      const prodUrlInTestRes = await createExternalCheckoutSession(
        {
          referenceCode: `FAH-TEST-URL-${crypto.randomUUID()}`,
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
          description: 'Test mode prod-URL guard',
        },
        {
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                id: 'chk_wrong_prod',
                checkout_url: 'https://pay.chargily.net/checkouts/chk_wrong_prod',
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )) as typeof fetch,
        }
      );
      assert.equal(prodUrlInTestRes.checkoutUrl, null);
      assert.equal(prodUrlInTestRes.error, 'Réponse invalide de la passerelle de paiement DZD.');

      // Valid test checkout succeeds strictly against /test/ endpoint
      fetchCalls = 0;
      let calledUrl = '';
      const goodTestRes = await createExternalCheckoutSession(
        {
          referenceCode: `FAH-TEST-OK-${crypto.randomUUID()}`,
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
          description: 'Valid test checkout',
        },
        {
          fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
            calledUrl = String(url);
            return spyFetch(url, init);
          }) as typeof fetch,
        }
      );
      assert.equal(fetchCalls, 1);
      assert.equal(calledUrl, 'https://pay.chargily.net/test/api/v2/checkouts');
      assert.equal(goodTestRes.configured, true);
      assert.equal(goodTestRes.checkoutId, 'chk_test_001');

      // 10d. Live mode with valid credentials -> passes startup & targets live endpoint; rejects test_ key & non-HTTPS APP_URL
      const validLiveEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        CHARGILY_MODE: 'live',
        CHARGILY_API_KEY: 'live_sk_production_secret_1234567890',
        CHARGILY_WEBHOOK_SECRET: 'live_wh_production_secret_1234567890',
        APP_URL: 'https://fahamni.example.dz',
      };
      const liveCheck = validatePaymentGatewayConfig(validLiveEnv);
      assert.equal(liveCheck.valid, true);
      assert.equal(liveCheck.status.mode, 'live');
      assert.equal(liveCheck.endpoint, 'https://pay.chargily.net/api/v2/checkouts');
      validateStartupEnvironment(validLiveEnv, { requireDistIndex: false });

      // Live mode with test_ key fails closed
      const liveWithTestKey = validatePaymentGatewayConfig({
        ...validLiveEnv,
        CHARGILY_API_KEY: 'test_sk_not_for_live_1234567890',
      });
      assert.equal(liveWithTestKey.valid, false);
      assert.ok(liveWithTestKey.errors.some((e) => e.includes('test-prefixed CHARGILY_API_KEY')));

      // Live mode with non-HTTPS APP_URL fails closed
      const liveWithHttpUrl = validatePaymentGatewayConfig({
        ...validLiveEnv,
        APP_URL: 'http://localhost:3000',
      });
      assert.equal(liveWithHttpUrl.valid, false);
      assert.ok(liveWithHttpUrl.errors.some((e) => e.includes('APP_URL to be configured with https://')));

      // 10e. Missing API key -> fails closed at startup and execution
      const missingKeyEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        CHARGILY_MODE: 'test',
        CHARGILY_WEBHOOK_SECRET: 'test_wh_valid_secret_1234567890',
      };
      assert.equal(validatePaymentGatewayConfig(missingKeyEnv).valid, false);
      assert.throws(
        () => validateStartupEnvironment(missingKeyEnv, { requireDistIndex: false }),
        /CHARGILY_API_KEY/
      );

      // 10f. Missing webhook secret -> fails closed at startup and execution
      const missingWebhookEnv: NodeJS.ProcessEnv = {
        ...baseEnv,
        CHARGILY_MODE: 'live',
        CHARGILY_API_KEY: 'live_sk_production_secret_1234567890',
      };
      assert.equal(validatePaymentGatewayConfig(missingWebhookEnv).valid, false);
      assert.throws(
        () => validateStartupEnvironment(missingWebhookEnv, { requireDistIndex: false }),
        /CHARGILY_WEBHOOK_SECRET/
      );

      // 10g. Webhook-only configuration (PAYMENT_WEBHOOK_SECRET only) -> checkoutConfigured is FALSE, 0 outbound calls
      delete process.env.CHARGILY_MODE;
      delete process.env.CHARGILY_API_KEY;
      delete process.env.CHARGILY_WEBHOOK_SECRET;
      process.env.PAYMENT_WEBHOOK_SECRET = 'generic_webhook_only_secret_123456';

      const whOnlyStatus = getPaymentProviderStatus();
      assert.equal(whOnlyStatus.configured, true);
      assert.equal(whOnlyStatus.webhookConfigured, true);
      assert.equal(whOnlyStatus.checkoutConfigured, false, 'Webhook-only mode must NEVER enable external checkout');
      assert.equal(whOnlyStatus.providerName, 'CONFIGURED_WEBHOOK_GATEWAY');
      assert.equal(whOnlyStatus.mode, 'unconfigured');

      fetchCalls = 0;
      const whOnlyCheckout = await createExternalCheckoutSession(
        {
          referenceCode: `FAH-WH-ONLY-${crypto.randomUUID()}`,
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
          description: 'Webhook-only must not call external checkout',
        },
        { fetchImpl: spyFetch }
      );
      assert.equal(fetchCalls, 0, 'Webhook-only config must make 0 outbound checkout fetch calls');
      assert.equal(whOnlyCheckout.externalProvider, 'CONFIGURED_WEBHOOK_GATEWAY');
      assert.equal(whOnlyCheckout.checkoutId, null);
      assert.equal(whOnlyCheckout.checkoutUrl, null);
      delete process.env.PAYMENT_WEBHOOK_SECRET;

      // 10h. Runtime configuration drift between startup initialization and payment execution fails closed
      // Step 1: Startup passes with valid test credentials
      validateStartupEnvironment(validTestEnv, { requireDistIndex: false });
      process.env.CHARGILY_MODE = 'test';
      process.env.CHARGILY_API_KEY = 'test_sk_valid_key_1234567890';
      process.env.CHARGILY_WEBHOOK_SECRET = 'test_wh_valid_secret_1234567890';

      // Step 2: Before payment execution, CHARGILY_MODE is mutated to an invalid value or deleted
      process.env.CHARGILY_MODE = 'invalid_drift_mode';
      fetchCalls = 0;
      const driftInvalidRes = await createExternalCheckoutSession(
        {
          referenceCode: `FAH-DRIFT-1-${crypto.randomUUID()}`,
          profileUid: uid,
          paymentPurpose: 'SUBSCRIPTION',
          amountDzd: 900,
          paymentMethod: 'CIB',
          intendedPlanTier: 'STUDENT_PRO',
          intendedBillingCycle: 'MONTHLY',
          description: 'Config drift invalid mode',
        },
        { fetchImpl: spyFetch }
      );
      assert.equal(fetchCalls, 0, 'Drifted invalid mode must NEVER call fetch or default to live');
      assert.equal(driftInvalidRes.configured, false);
      assert.equal(driftInvalidRes.checkoutUrl, null);
      assert.equal(driftInvalidRes.error, 'La configuration de la passerelle de paiement DZD est invalide.');

      // Step 3: Mutated by deleting CHARGILY_MODE entirely
      delete process.env.CHARGILY_MODE;
      fetchCalls = 0;
      const driftDeletedRes = await createExternalCheckoutSession(
        {
          referenceCode: `FAH-DRIFT-2-${crypto.randomUUID()}`,
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
          description: 'Config drift missing mode',
        },
        { fetchImpl: spyFetch }
      );
      assert.equal(fetchCalls, 0, 'Drifted missing mode must NEVER call fetch or default to live');
      assert.equal(driftDeletedRes.configured, false);
      assert.equal(driftDeletedRes.checkoutUrl, null);

      // Verify student wallet and subscription were never prematurely credited/activated
      const [studentAfter] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(studentAfter.creditsDzd, 500);
      assert.equal(studentAfter.planTier, 'FREE');

      return 'All 8 payment provider config scenarios (missing/invalid mode, test/live isolation, missing key/webhook, webhook-only, runtime config drift) failed closed with 0 unauthorized live requests';
    });

    // ------------------------------------------------------------------
    // 11. P1: Strict Webhook Payment-Provider & Checkout ID Binding
    // ------------------------------------------------------------------
    await runTest('11. Webhook settlement enforces strict provider binding & required checkout ID without state mutation', async () => {
      const uid = await createEphemeralStudent(1000);

      const chargilySecret = `chg-bind-secret-${crypto.randomBytes(12).toString('hex')}`;
      const genericSecret = `gen-bind-secret-${crypto.randomBytes(12).toString('hex')}`;
      const nowSec = Math.floor(Date.now() / 1000);

      // 11a. Create a CHARGILY_PAY-bound subscription payment with persisted checkout ID
      process.env.CHARGILY_MODE = 'test';
      process.env.CHARGILY_API_KEY = `test_sk_bind_${crypto.randomBytes(8).toString('hex')}`;
      process.env.CHARGILY_WEBHOOK_SECRET = chargilySecret;
      process.env.PAYMENT_WEBHOOK_SECRET = genericSecret;

      const boundCheckoutId = `chk_bound_${crypto.randomBytes(6).toString('hex')}`;
      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            id: boundCheckoutId,
            checkout_url: `https://pay.chargily.net/test/checkouts/${boundCheckoutId}`,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      let chargilySub: Awaited<ReturnType<typeof requestSubscriptionPlanChange>>;
      try {
        chargilySub = await requestSubscriptionPlanChange({
          uid,
          planTier: 'STUDENT_PRO',
          billingCycle: 'MONTHLY',
          paymentMethod: 'EDAHABIA',
          idempotencyKey: `bind-sub-${crypto.randomUUID()}`,
        });
      } finally {
        globalThis.fetch = prevFetch;
      }

      assert.equal(chargilySub.payment!.externalProvider, 'CHARGILY_PAY');
      assert.equal(chargilySub.payment!.providerCheckoutId, boundCheckoutId);
      const subRef = chargilySub.payment!.referenceCode;

      // 11b. Cross-provider attack: valid CONFIGURED_WEBHOOK_GATEWAY webhook with matching amount/user/ref
      // MUST BE REJECTED without modifying payment, subscription, wallet, or externalProvider!
      const crossProviderPayload = JSON.stringify({
        eventId: `evt-cross-${crypto.randomUUID()}`,
        eventType: 'payment.completed',
        referenceCode: subRef,
        providerCheckoutId: boundCheckoutId,
        providerTransactionId: `tx-cross-${crypto.randomUUID()}`,
        status: 'COMPLETED',
        amountDzd: 1500,
        currency: 'DZD',
        customerUid: uid,
        intendedPlanTier: 'STUDENT_PRO',
        intendedBillingCycle: 'MONTHLY',
      });
      const verifiedCross = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(crossProviderPayload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(
            crossProviderPayload,
            nowSec,
            genericSecret
          ),
        },
      });
      assert.equal(verifiedCross.ok, true);
      if (!verifiedCross.ok) throw new Error('Expected valid generic webhook signature');
      assert.equal(verifiedCross.event.provider, 'CONFIGURED_WEBHOOK_GATEWAY');

      const crossOutcome = await settleVerifiedPaymentEvent(verifiedCross.event);
      assert.equal(crossOutcome.outcome, 'VERIFICATION_FAILED');
      assert.ok(crossOutcome.reason?.includes('Provider mismatch'));

      // Verify zero state change on payment, subscription, profile, wallet ledger
      const [payAfterCross] = await db.select().from(payments).where(eq(payments.referenceCode, subRef));
      assert.equal(payAfterCross.status, 'PENDING');
      assert.equal(payAfterCross.externalProvider, 'CHARGILY_PAY', 'externalProvider must never be overwritten');
      const [subAfterCross] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, chargilySub.subscription!.id));
      assert.equal(subAfterCross.status, 'PENDING_PAYMENT');
      const [profAfterCross] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profAfterCross.planTier, 'FREE');
      assert.equal(profAfterCross.creditsDzd, 1000);

      // 11c. Mismatched checkout ID on correct provider (CHARGILY_PAY) MUST BE REJECTED
      const wrongCheckoutPayload = JSON.stringify({
        id: `evt-wrong-chk-${crypto.randomUUID()}`,
        type: 'checkout.paid',
        data: {
          id: 'chk_different_session_999',
          amount: 1500,
          currency: 'dzd',
          status: 'paid',
          metadata: {
            referenceCode: subRef,
            customerUid: uid,
            intendedPlanTier: 'STUDENT_PRO',
            intendedBillingCycle: 'MONTHLY',
          },
        },
      });
      const verifiedWrongChk = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(wrongCheckoutPayload),
        headers: {
          signature: computeChargilyWebhookSignature(wrongCheckoutPayload, chargilySecret),
        },
      });
      assert.equal(verifiedWrongChk.ok, true);
      if (!verifiedWrongChk.ok) throw new Error('Expected valid Chargily sig');
      const wrongChkOutcome = await settleVerifiedPaymentEvent(verifiedWrongChk.event);
      assert.equal(wrongChkOutcome.outcome, 'VERIFICATION_FAILED');
      assert.ok(wrongChkOutcome.reason?.includes('checkout ID'));

      // 11d. Missing checkout ID on CHARGILY_PAY event MUST BE REJECTED (never skipped!)
      const missingChkOutcome = await settleVerifiedPaymentEvent({
        ...verifiedWrongChk.event,
        eventId: `evt-missing-chk-${crypto.randomUUID()}`,
        providerCheckoutId: null,
      });
      assert.equal(missingChkOutcome.outcome, 'VERIFICATION_FAILED');
      assert.ok(missingChkOutcome.reason?.includes('missing its checkout identifier'));

      // 11e. Invalid signature leaves zero state change
      const invalidSigRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(wrongCheckoutPayload),
        headers: { signature: '00'.repeat(32) },
      });
      assert.equal(invalidSigRes.ok, false);
      if (!invalidSigRes.ok) assert.equal(invalidSigRes.statusCode, 401);

      // 11f. Correct provider + matching checkout ID settles cleanly ONCE, duplicate grants nothing extra
      const validChargilyPayload = JSON.stringify({
        id: `evt-good-bind-${crypto.randomUUID()}`,
        type: 'checkout.paid',
        data: {
          id: boundCheckoutId,
          amount: 1500,
          currency: 'dzd',
          status: 'paid',
          metadata: {
            referenceCode: subRef,
            customerUid: uid,
            intendedPlanTier: 'STUDENT_PRO',
            intendedBillingCycle: 'MONTHLY',
          },
        },
      });
      const verifiedGood = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(validChargilyPayload),
        headers: {
          signature: computeChargilyWebhookSignature(validChargilyPayload, chargilySecret),
        },
      });
      assert.equal(verifiedGood.ok, true);
      if (!verifiedGood.ok) throw new Error('Expected valid Chargily webhook');

      const settledGood = await settleVerifiedPaymentEvent(verifiedGood.event);
      assert.equal(settledGood.outcome, 'SETTLED');
      assert.equal(settledGood.planTier, 'STUDENT_PRO');

      const duplicateGood = await settleVerifiedPaymentEvent(verifiedGood.event);
      assert.equal(duplicateGood.outcome, 'DUPLICATE_EVENT');
      assert.equal(duplicateGood.replayed, true);

      // 11g. Reverse cross-provider attack: payment bound to CONFIGURED_WEBHOOK_GATEWAY cannot be settled by CHARGILY_PAY
      delete process.env.CHARGILY_MODE;
      delete process.env.CHARGILY_API_KEY;
      delete process.env.CHARGILY_WEBHOOK_SECRET;
      process.env.PAYMENT_WEBHOOK_SECRET = genericSecret;

      const genericTopUp = await initiateWalletTopUp({
        uid,
        amountDzd: 500,
        paymentMethod: 'CIB',
      });
      assert.equal(genericTopUp.payment.externalProvider, 'CONFIGURED_WEBHOOK_GATEWAY');

      process.env.CHARGILY_WEBHOOK_SECRET = chargilySecret;
      const reverseAttackPayload = JSON.stringify({
        id: `evt-rev-cross-${crypto.randomUUID()}`,
        type: 'checkout.paid',
        data: {
          id: 'chk_forged_reverse',
          amount: 500,
          currency: 'dzd',
          status: 'paid',
          metadata: {
            referenceCode: genericTopUp.payment.referenceCode,
            customerUid: uid,
          },
        },
      });
      const verifiedRev = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(reverseAttackPayload),
        headers: {
          signature: computeChargilyWebhookSignature(reverseAttackPayload, chargilySecret),
        },
      });
      assert.equal(verifiedRev.ok, true);
      if (!verifiedRev.ok) throw new Error('Expected valid Chargily signature');
      const revOutcome = await settleVerifiedPaymentEvent(verifiedRev.event);
      assert.equal(revOutcome.outcome, 'VERIFICATION_FAILED');

      const [profFinal] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profFinal.creditsDzd, 1000, 'Wallet balance must remain 1000 after rejected reverse cross-provider webhook');

      // 11h. CHARGILY_PAY payment without persisted providerCheckoutId cannot be settled
      const [orphanPay] = await db
        .insert(payments)
        .values({
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 500,
          currency: 'DZD',
          provider: 'EDAHABIA',
          externalProvider: 'CHARGILY_PAY',
          providerCheckoutId: null,
          referenceCode: `FAH-ORPHAN-${crypto.randomUUID().slice(0, 8)}`,
          status: 'PENDING',
        })
        .returning();

      const orphanOutcome = await settleVerifiedPaymentEvent({
        ...verifiedRev.event,
        eventId: `evt-orphan-${crypto.randomUUID()}`,
        referenceCode: orphanPay.referenceCode,
        providerCheckoutId: 'chk_supplied_but_not_persisted',
      });
      assert.equal(orphanOutcome.outcome, 'VERIFICATION_FAILED');
      assert.ok(orphanOutcome.reason?.includes('no persisted checkout identifier'));

      // 11i. Ambiguous webhook presenting BOTH provider signature headers while both secrets are configured MUST BE REJECTED
      const dualHeaderPayload = JSON.stringify({
        eventId: `evt-dual-${crypto.randomUUID()}`,
        eventType: 'payment.completed',
        referenceCode: genericTopUp.payment.referenceCode,
        status: 'COMPLETED',
        amountDzd: 500,
        currency: 'DZD',
        customerUid: uid,
      });
      const dualHeaderRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(dualHeaderPayload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(
            dualHeaderPayload,
            nowSec,
            genericSecret
          ),
          signature: computeChargilyWebhookSignature(dualHeaderPayload, chargilySecret),
        },
      });
      assert.equal(dualHeaderRes.ok, false);
      if (!dualHeaderRes.ok) {
        assert.equal(dualHeaderRes.statusCode, 401);
        assert.equal(dualHeaderRes.code, 'AMBIGUOUS_WEBHOOK_SIGNATURE');
      }

      // 11j. Wrong provider targeting an ALREADY COMPLETED payment MUST be rejected as VERIFICATION_FAILED (never ALREADY_SETTLED)
      const wrongProviderCompletedPayload = JSON.stringify({
        eventId: `evt-wrong-done-${crypto.randomUUID()}`,
        eventType: 'payment.completed',
        referenceCode: subRef,
        providerCheckoutId: boundCheckoutId,
        providerTransactionId: `tx-wrong-done-${crypto.randomUUID()}`,
        status: 'COMPLETED',
        amountDzd: 1500,
        currency: 'DZD',
        customerUid: uid,
      });
      const verifiedWrongDone = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(wrongProviderCompletedPayload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(
            wrongProviderCompletedPayload,
            nowSec,
            genericSecret
          ),
        },
      });
      assert.equal(verifiedWrongDone.ok, true);
      if (!verifiedWrongDone.ok) throw new Error('Expected valid generic sig');
      const wrongDoneOutcome = await settleVerifiedPaymentEvent(verifiedWrongDone.event);
      assert.equal(
        wrongDoneOutcome.outcome,
        'VERIFICATION_FAILED',
        'Mismatched provider must be rejected even on already-completed payment'
      );
      assert.ok(wrongDoneOutcome.reason?.includes('Provider mismatch'));

      // 11k. Concurrent delivery of the same valid webhook event while BOTH secrets are configured -> exactly 1 SETTLED, wallet credited once
      const concurrentEventId = `evt-conc-bind-${crypto.randomUUID()}`;
      const concurrentGenericPayload = JSON.stringify({
        eventId: concurrentEventId,
        eventType: 'payment.completed',
        referenceCode: genericTopUp.payment.referenceCode,
        providerTransactionId: `tx-conc-${crypto.randomUUID()}`,
        status: 'COMPLETED',
        amountDzd: 500,
        currency: 'DZD',
        customerUid: uid,
      });
      const verifiedConcurrent = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(concurrentGenericPayload),
        headers: {
          'x-fahamni-timestamp': String(nowSec),
          'x-fahamni-signature': computeTimestampedWebhookSignature(
            concurrentGenericPayload,
            nowSec,
            genericSecret
          ),
        },
      });
      assert.equal(verifiedConcurrent.ok, true);
      if (!verifiedConcurrent.ok) throw new Error('Expected valid generic sig');

      const concurrentOutcomes = await Promise.all(
        Array.from({ length: 5 }, () => settleVerifiedPaymentEvent(verifiedConcurrent.event))
      );
      assert.equal(
        concurrentOutcomes.filter((o) => o.outcome === 'SETTLED').length,
        1,
        'Exactly one concurrent webhook delivery should settle the payment'
      );
      assert.equal(
        concurrentOutcomes.filter(
          (o) => o.outcome === 'DUPLICATE_EVENT' || o.outcome === 'ALREADY_SETTLED'
        ).length,
        4,
        'All other concurrent deliveries must return idempotent replay outcomes'
      );
      const [profAfterConc] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(profAfterConc.creditsDzd, 1500, 'Wallet must be credited exactly +500 DZD once');

      // 11l. Persisted providerTransactionId mismatch on correct provider MUST BE REJECTED
      const [boundTxPay] = await db
        .insert(payments)
        .values({
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 500,
          currency: 'DZD',
          provider: 'CIB',
          externalProvider: 'CONFIGURED_WEBHOOK_GATEWAY',
          providerTransactionId: 'tx_persisted_expected_123',
          referenceCode: `FAH-TXBIND-${crypto.randomUUID().slice(0, 8)}`,
          status: 'PENDING',
        })
        .returning();

      const wrongTxOutcome = await settleVerifiedPaymentEvent({
        ...verifiedConcurrent.event,
        eventId: `evt-wrong-tx-${crypto.randomUUID()}`,
        referenceCode: boundTxPay.referenceCode,
        providerTransactionId: 'tx_wrong_999',
      });
      assert.equal(wrongTxOutcome.outcome, 'VERIFICATION_FAILED');
      assert.ok(wrongTxOutcome.reason?.includes('Provider transaction ID'));

      // 11m. Out-of-order & invalid payment state transitions (COMPLETED -> FAILED, CANCELLED -> COMPLETED, FAILED -> COMPLETED)
      const completedToFailed = await settleVerifiedPaymentEvent({
        ...verifiedConcurrent.event,
        eventId: `evt-done-to-fail-${crypto.randomUUID()}`,
        verifiedStatus: 'FAILED',
        failureReason: 'Late out-of-order failure',
      });
      assert.equal(completedToFailed.outcome, 'INVALID_TRANSITION');

      const [failedPay] = await db
        .insert(payments)
        .values({
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 500,
          currency: 'DZD',
          provider: 'CIB',
          externalProvider: 'CONFIGURED_WEBHOOK_GATEWAY',
          referenceCode: `FAH-FAIL-TR-${crypto.randomUUID().slice(0, 8)}`,
          status: 'FAILED',
        })
        .returning();
      const failedToCompleted = await settleVerifiedPaymentEvent({
        ...verifiedConcurrent.event,
        eventId: `evt-fail-to-done-${crypto.randomUUID()}`,
        referenceCode: failedPay.referenceCode,
        verifiedStatus: 'COMPLETED',
      });
      assert.equal(failedToCompleted.outcome, 'INVALID_TRANSITION');

      const [cancelledPay] = await db
        .insert(payments)
        .values({
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 500,
          currency: 'DZD',
          provider: 'CIB',
          externalProvider: 'CONFIGURED_WEBHOOK_GATEWAY',
          referenceCode: `FAH-CANC-TR-${crypto.randomUUID().slice(0, 8)}`,
          status: 'CANCELLED',
        })
        .returning();
      const cancelledToCompleted = await settleVerifiedPaymentEvent({
        ...verifiedConcurrent.event,
        eventId: `evt-canc-to-done-${crypto.randomUUID()}`,
        referenceCode: cancelledPay.referenceCode,
        verifiedStatus: 'COMPLETED',
      });
      assert.equal(cancelledToCompleted.outcome, 'INVALID_TRANSITION');

      const [profAfterInvalidTrans] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid));
      assert.equal(
        profAfterInvalidTrans.creditsDzd,
        1500,
        'Invalid state transitions must not alter wallet balance'
      );

      return 'Provider binding (both directions + already-completed), dual-header rejection, concurrent idempotency, persisted tx/checkout ID matching, and invalid transitions verified';
    });

    // ------------------------------------------------------------------
    // 12. P2: Explicit Payment-Method Mapping & URL-Parser Environment Isolation
    // ------------------------------------------------------------------
    await runTest('12. Explicit payment-method mapping rejects BARIDIMOB and URL parser enforces test/live isolation', async () => {
      const uid = await createEphemeralStudent(500);

      // 12a. Explicit payment method mapping (EDAHABIA -> edahabia, CIB -> cib; BARIDIMOB & unknown throw)
      assert.equal(mapPaymentMethodToChargily('EDAHABIA'), 'edahabia');
      assert.equal(mapPaymentMethodToChargily('CIB'), 'cib');
      assert.throws(() => mapPaymentMethodToChargily('BARIDIMOB'), /Unsupported payment method/);
      assert.throws(() => mapPaymentMethodToChargily('UNKNOWN'), /Unsupported payment method/);

      // 12b. API schemas reject BARIDIMOB cleanly
      assert.equal(
        topUpWalletSchema.safeParse({ amountDzd: 1000, paymentMethod: 'BARIDIMOB' }).success,
        false,
        'topUpWalletSchema must reject BARIDIMOB'
      );
      assert.equal(
        changeSubscriptionSchema.safeParse({
          planTier: 'STUDENT_PRO',
          billingCycle: 'MONTHLY',
          paymentMethod: 'BARIDIMOB',
        }).success,
        false,
        'changeSubscriptionSchema must reject BARIDIMOB'
      );
      assert.equal(
        topUpWalletSchema.safeParse({ amountDzd: 1000, paymentMethod: 'EDAHABIA' }).success,
        true
      );
      assert.equal(
        topUpWalletSchema.safeParse({ amountDzd: 1000, paymentMethod: 'CIB' }).success,
        true
      );

      // 12c. Service layer rejects BARIDIMOB BEFORE creating any pending payment record
      await assert.rejects(
        () =>
          initiateWalletTopUp({
            uid,
            amountDzd: 1000,
            paymentMethod: 'BARIDIMOB' as unknown as 'EDAHABIA',
          }),
        (err: unknown) => err instanceof FinancialError && err.statusCode === 400
      );
      await assert.rejects(
        () =>
          requestSubscriptionPlanChange({
            uid,
            planTier: 'STUDENT_PRO',
            billingCycle: 'MONTHLY',
            paymentMethod: 'BARIDIMOB' as unknown as 'EDAHABIA',
          }),
        (err: unknown) => err instanceof FinancialError && err.statusCode === 400
      );
      await assert.rejects(
        () =>
          initiateWalletTopUp({
            uid,
            amountDzd: 1000,
            paymentMethod: 'PAYPAL' as unknown as 'EDAHABIA',
          }),
        (err: unknown) => err instanceof FinancialError && err.statusCode === 400
      );
      const paymentsAfterBaridimob = await db
        .select()
        .from(payments)
        .where(eq(payments.profileUid, uid));
      assert.equal(
        paymentsAfterBaridimob.length,
        0,
        'Unsupported BARIDIMOB and unknown methods must NEVER create a pending payment row'
      );

      // 12d. Verify gateway sends exact mapped payment_method for EDAHABIA and CIB
      const testEnv: NodeJS.ProcessEnv = {
        CHARGILY_MODE: 'test',
        CHARGILY_API_KEY: 'test_sk_map_1234567890',
        CHARGILY_WEBHOOK_SECRET: 'test_wh_map_1234567890',
        APP_URL: 'https://fahamni.example.dz',
      };
      const capturedBodies: Array<Record<string, unknown>> = [];
      const captureFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBodies.push(JSON.parse(String(init?.body || '{}')));
        return new Response(
          JSON.stringify({
            id: 'chk_method_ok',
            checkout_url: 'https://pay.chargily.net/test/checkouts/chk_method_ok',
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      await createExternalCheckoutSession(
        {
          referenceCode: 'FAH-MAP-1',
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
          description: 'Edahabia mapping test',
        },
        { env: testEnv, fetchImpl: captureFetch }
      );
      await createExternalCheckoutSession(
        {
          referenceCode: 'FAH-MAP-2',
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'CIB',
          description: 'CIB mapping test',
        },
        { env: testEnv, fetchImpl: captureFetch }
      );
      assert.equal(capturedBodies[0].payment_method, 'edahabia');
      assert.equal(capturedBodies[1].payment_method, 'cib');

      // Unsupported method passed directly to gateway fails closed without calling fetch
      let unexpectedFetchCalls = 0;
      const baridimobGatewayRes = await createExternalCheckoutSession(
        {
          referenceCode: 'FAH-MAP-3',
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'BARIDIMOB' as unknown as 'EDAHABIA',
          description: 'BaridiMob must fail closed',
        },
        {
          env: testEnv,
          fetchImpl: (async () => {
            unexpectedFetchCalls += 1;
            return new Response('{}', { status: 200 });
          }) as typeof fetch,
        }
      );
      assert.equal(unexpectedFetchCalls, 0);
      assert.equal(baridimobGatewayRes.checkoutUrl, null);
      assert.equal(baridimobGatewayRes.error, 'Mode de paiement non pris en charge.');

      // 12e. Strict URL-parser environment isolation
      // Valid URLs accepted in matching mode
      assert.equal(
        validateChargilyCheckoutUrl('https://pay.chargily.net/test/checkouts/chk_abc123', 'test').ok,
        true
      );
      assert.equal(
        validateChargilyCheckoutUrl('https://pay.chargily.net/checkouts/chk_live123', 'live').ok,
        true
      );
      assert.equal(
        validateChargilyApiEndpoint('https://pay.chargily.net/test/api/v2/checkouts', 'test').ok,
        true
      );
      assert.equal(
        validateChargilyApiEndpoint('https://pay.chargily.net/api/v2/checkouts', 'live').ok,
        true
      );

      // Cross-environment rejection: live rejects /test/*, test rejects /checkouts/*
      assert.equal(
        validateChargilyCheckoutUrl('https://pay.chargily.net/test/checkouts/chk_abc123', 'live').ok,
        false,
        'Live mode MUST explicitly reject /test/ checkout URLs'
      );
      assert.equal(
        validateChargilyCheckoutUrl('https://pay.chargily.net/TEST/checkouts/chk_abc123', 'live').ok,
        false,
        'Live mode MUST reject case-variant /TEST/ paths'
      );
      assert.equal(
        validateChargilyCheckoutUrl('https://pay.chargily.net/checkouts/chk_live123', 'test').ok,
        false,
        'Test mode MUST reject live /checkouts/ URLs'
      );

      // Untrusted hosts, lookalikes, subdomains, non-HTTPS, explicit ports, credentials, trailing slashes, malformed URLs, path traversal/variants
      const maliciousUrls = [
        'http://pay.chargily.net/checkouts/chk_1',
        'http://pay.chargily.net/test/checkouts/chk_1',
        'https://evil.chargily.net/checkouts/chk_1',
        'https://api.pay.chargily.net/checkouts/chk_1',
        'https://evil-pay.chargily.net/checkouts/chk_1',
        'https://pay.chargily.net.evil.com/checkouts/chk_1',
        'https://pay.chargily.net@evil.com/checkouts/chk_1',
        'https://pay.chargily.net:8443/checkouts/chk_1',
        'https://pay.chargily.net:443/checkouts/chk_1',
        'https://user:pass@pay.chargily.net/checkouts/chk_1',
        'https://user@pay.chargily.net/test/checkouts/chk_1',
        'https://pay.chargily.net/test/../checkouts/chk_1',
        'https://pay.chargily.net/checkouts/../test/checkouts/chk_1',
        'https://pay.chargily.net/checkouts/%2e%2e/test/checkouts/chk_1',
        'https://pay.chargily.net/checkouts/chk_1/..%2fchk_2',
        'https://pay.chargily.net//checkouts/chk_1',
        'https://pay.chargily.net/checkouts/chk_1/',
        'https://pay.chargily.net/test/checkouts/chk_1/',
        'https://pay.chargily.net/checkouts/chk_1/extra',
        'https://pay.chargily.net/test/other/chk_1',
        'https://pay.chargily.net/checkouts/',
        'not-a-valid-url',
        '',
        'javascript:alert(1)',
      ];
      for (const badUrl of maliciousUrls) {
        assert.equal(
          validateChargilyCheckoutUrl(badUrl, 'live').ok,
          false,
          `Live mode must reject unsafe URL: ${badUrl}`
        );
        assert.equal(
          validateChargilyCheckoutUrl(badUrl, 'test').ok,
          false,
          `Test mode must reject unsafe URL: ${badUrl}`
        );
      }

      // End-to-end live mode rejecting a /test/ checkout_url returned by provider
      const liveEnv: NodeJS.ProcessEnv = {
        CHARGILY_MODE: 'live',
        CHARGILY_API_KEY: 'live_sk_isolation_1234567890',
        CHARGILY_WEBHOOK_SECRET: 'live_wh_isolation_1234567890',
        APP_URL: 'https://fahamni.example.dz',
      };
      const liveGotTestUrl = await createExternalCheckoutSession(
        {
          referenceCode: 'FAH-LIVE-ISO-1',
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'CIB',
          description: 'Live mode rejects test checkout URL',
        },
        {
          env: liveEnv,
          fetchImpl: (async () =>
            new Response(
              JSON.stringify({
                id: 'chk_leak_test',
                checkout_url: 'https://pay.chargily.net/test/checkouts/chk_leak_test',
              }),
              { status: 201, headers: { 'Content-Type': 'application/json' } }
            )) as typeof fetch,
        }
      );
      assert.equal(liveGotTestUrl.checkoutUrl, null);
      assert.equal(liveGotTestUrl.checkoutId, null);
      assert.equal(liveGotTestUrl.error, 'Réponse invalide de la passerelle de paiement DZD.');

      return 'Explicit EDAHABIA/CIB mapping verified, BARIDIMOB rejected before DB insert, and URL parser enforced strict test/live host/port/credential/path isolation';
    });

    // ------------------------------------------------------------------
    // 13. Numeric Safety, Integer Bounds, Overflow Prevention & Currency Invariants
    // ------------------------------------------------------------------
    await runTest('13. Numeric safety, integer bounds, overflow prevention & currency invariants', async () => {
      const uid = await createEphemeralStudent(1000);

      // 13a. validateDzdAmount unit checks
      assert.throws(
        () => validateDzdAmount(0),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400 && err.message.includes('between 1 and')
      );
      assert.throws(
        () => validateDzdAmount(-500),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );
      assert.throws(
        () => validateDzdAmount(10.5),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400 && err.message.includes('whole integer')
      );
      assert.throws(
        () => validateDzdAmount(1e-8),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );
      assert.throws(
        () => validateDzdAmount(NaN),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400 && err.message.includes('finite')
      );
      assert.throws(
        () => validateDzdAmount(Infinity),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );
      assert.throws(
        () => validateDzdAmount('1000'),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );
      assert.throws(
        () => validateDzdAmount(2_147_483_648),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );
      assert.throws(
        () => validateDzdAmount(Number.MAX_SAFE_INTEGER + 1),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );

      // 13b. initiateWalletTopUp rejects non-integer/invalid amounts
      await assert.rejects(
        async () => initiateWalletTopUp({ uid, amountDzd: 1000.5 as any, paymentMethod: 'EDAHABIA' }),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );
      await assert.rejects(
        async () => initiateWalletTopUp({ uid, amountDzd: -1000 as any, paymentMethod: 'EDAHABIA' }),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );
      await assert.rejects(
        async () => initiateWalletTopUp({ uid, amountDzd: 2_147_483_648 as any, paymentMethod: 'EDAHABIA' }),
        (err: Error) => err instanceof FinancialError && err.statusCode === 400
      );

      // 13c. Wallet overflow prevention on settlement when balance + topup > 2,147,483,647 DZD
      const overflowUid = await createEphemeralStudent(2_147_483_000);

      const [overflowPay] = await db
        .insert(payments)
        .values({
          profileUid: overflowUid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          currency: 'DZD',
          provider: 'EDAHABIA',
          externalProvider: 'CONFIGURED_WEBHOOK_GATEWAY',
          referenceCode: `FAH-OFLOW-${crypto.randomUUID().slice(0, 8)}`,
          status: 'PENDING',
        })
        .returning();

      const overflowOutcome = await settleVerifiedPaymentEvent({
        eventId: `evt-oflow-${crypto.randomUUID()}`,
        eventType: 'payment.completed',
        provider: 'CONFIGURED_WEBHOOK_GATEWAY',
        referenceCode: overflowPay.referenceCode,
        verifiedStatus: 'COMPLETED',
        providerCheckoutId: null,
        providerTransactionId: null,
        amountDzd: 1000,
        currency: 'DZD',
        customerUid: overflowUid,
        intendedPlanTier: null,
        intendedBillingCycle: null,
        failureReason: null,
        signatureHash: 'sig-oflow',
        payloadSha256: 'sha-oflow',
      });

      assert.equal(overflowOutcome.outcome, 'VERIFICATION_FAILED');
      assert.ok(overflowOutcome.reason?.includes('Wallet overflow prevented'));

      const [overflowProf] = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, overflowUid));
      assert.equal(overflowProf.creditsDzd, 2_147_483_000, 'Wallet balance must remain unchanged after overflow rejection');

      // 13d. DB CHECK constraint rejects negative student_profiles.credits_dzd
      await assert.rejects(
        async () => {
          await db
            .update(studentProfiles)
            .set({ creditsDzd: -50 })
            .where(eq(studentProfiles.profileUid, uid));
        },
        (err: any) => {
          const msg = `${err?.message || ''} ${err?.cause?.message || ''}`;
          return msg.includes('student_profiles_credits_non_negative') || msg.includes('violates check constraint');
        }
      );

      // 13e. DB CHECK constraint rejects negative wallet_ledger_entries.balance_after_dzd
      await assert.rejects(
        async () => {
          await db.insert(walletLedgerEntries).values({
            profileUid: uid,
            entryType: 'SUBSCRIPTION_DEBIT',
            deltaDzd: -2000,
            balanceBeforeDzd: 1000,
            balanceAfterDzd: -1000,
            currency: 'DZD',
            referenceCode: `FAH-LEAK-${crypto.randomUUID()}`,
            idempotencyKey: `leak-key-${crypto.randomUUID()}`,
          });
        },
        (err: any) => {
          const msg = `${err?.message || ''} ${err?.cause?.message || ''}`;
          return msg.includes('wallet_ledger_balance_after_non_negative') || msg.includes('violates check constraint');
        }
      );

      // 13f. DB CHECK constraint rejects non-DZD currency in payments & ledger
      await assert.rejects(
        async () => {
          await db.insert(payments).values({
            profileUid: uid,
            amountDzd: 1000,
            currency: 'USD',
            provider: 'EDAHABIA',
            referenceCode: `FAH-USD-${crypto.randomUUID().slice(0, 8)}`,
          });
        },
        (err: any) => {
          const msg = `${err?.message || ''} ${err?.cause?.message || ''}`;
          return msg.includes('payments_valid_currency') || msg.includes('violates check constraint');
        }
      );

      return 'Validated Number.isSafeInteger, integer bounds, overflow prevention, DB CHECK constraints, negative balance protection & DZD currency invariants';
    });

    // ------------------------------------------------------------------
    // 14. Webhook Integrity, Raw-Body Byte Tamper Detection, Unknown Event Types & Post-Insertion Rollback
    // ------------------------------------------------------------------
    await runTest('14. Webhook raw-body byte tamper, unknown event types & post-insertion transaction rollback', async () => {
      const uid = await createEphemeralStudent(1000);

      const chargilySecret = `chg-raw-${crypto.randomBytes(8).toString('hex')}`;
      process.env.CHARGILY_MODE = 'test';
      process.env.CHARGILY_API_KEY = `test_sk_raw_${crypto.randomBytes(8).toString('hex')}`;
      process.env.CHARGILY_WEBHOOK_SECRET = chargilySecret;

      // 14a. 1-byte raw-body tamper breaks signature verification (401)
      const validPayloadStr = JSON.stringify({
        id: `evt-raw-${crypto.randomUUID()}`,
        type: 'checkout.paid',
        data: {
          id: `chk-raw-${crypto.randomUUID()}`,
          amount: 1000,
          currency: 'dzd',
          status: 'paid',
          metadata: { referenceCode: 'FAH-REF-RAW', customerUid: uid },
        },
      });
      const validSig = computeChargilyWebhookSignature(validPayloadStr, chargilySecret);

      // Tamper 1 character in body without changing signature
      const tamperedBodyStr = validPayloadStr.replace('1000', '2000');
      const tamperedRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(tamperedBodyStr),
        headers: { signature: validSig },
      });
      assert.equal(tamperedRes.ok, false);
      if (!tamperedRes.ok) {
        assert.equal(tamperedRes.statusCode, 401);
        assert.equal(tamperedRes.code, 'INVALID_WEBHOOK_SIGNATURE');
      }

      // 14b. Unknown event type (e.g. 'checkout.refunded') fails schema validation (400)
      const unknownTypePayload = JSON.stringify({
        id: `evt-unk-${crypto.randomUUID()}`,
        type: 'checkout.refunded',
        data: {
          id: `chk-unk-${crypto.randomUUID()}`,
          amount: 1000,
          currency: 'dzd',
          status: 'refunded',
          metadata: { referenceCode: 'FAH-REF-UNK', customerUid: uid },
        },
      });
      const unknownTypeSig = computeChargilyWebhookSignature(unknownTypePayload, chargilySecret);
      const unknownTypeRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(unknownTypePayload),
        headers: { signature: unknownTypeSig },
      });
      assert.equal(unknownTypeRes.ok, false);
      if (!unknownTypeRes.ok) {
        assert.equal(unknownTypeRes.statusCode, 400);
        assert.equal(unknownTypeRes.code, 'INVALID_CHARGILY_PAYLOAD');
      }

      // 14c. Post-event-insertion transaction rollback removes webhook record from DB 100%
      const rbChkId = `chk_rb_${crypto.randomUUID().slice(0, 8)}`;
      const prevFetch14 = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            id: rbChkId,
            checkout_url: `https://pay.chargily.net/test/checkouts/${rbChkId}`,
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      let topUp: Awaited<ReturnType<typeof initiateWalletTopUp>>;
      try {
        topUp = await initiateWalletTopUp({
          uid,
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
        });
      } finally {
        globalThis.fetch = prevFetch14;
      }
      const refCode = topUp.payment.referenceCode;

      const rollbackEventId = `evt-rollback-${crypto.randomUUID()}`;
      const rollbackPayload = JSON.stringify({
        id: rollbackEventId,
        type: 'checkout.paid',
        data: {
          id: topUp.payment.providerCheckoutId || `chk-rb-${crypto.randomUUID()}`,
          amount: 1000,
          currency: 'dzd',
          status: 'paid',
          metadata: { referenceCode: refCode, customerUid: uid },
        },
      });
      const rollbackSig = computeChargilyWebhookSignature(rollbackPayload, chargilySecret);
      const verifiedRollback = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(rollbackPayload),
        headers: { signature: rollbackSig },
      });
      assert.equal(verifiedRollback.ok, true);
      if (!verifiedRollback.ok) throw new Error('Expected valid Chargily sig');

      // Force a transaction failure inside beforeCommitHook AFTER webhook event insertion
      await assert.rejects(
        async () => {
          await settleVerifiedPaymentEvent(verifiedRollback.event, {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_FAILURE_AFTER_WEBHOOK_INSERT');
            },
          });
        },
        (err: Error) => err.message.includes('SIMULATED_FAILURE_AFTER_WEBHOOK_INSERT')
      );

      // Verify that paymentWebhookEvents table has NO record of rollbackEventId
      const webhookRows = await db
        .select()
        .from(paymentWebhookEvents)
        .where(eq(paymentWebhookEvents.eventId, rollbackEventId));
      assert.equal(webhookRows.length, 0, 'Rolled back webhook event must leave 0 rows in paymentWebhookEvents');

      // Verify payment status remains PENDING and wallet balance remains 1000
      const [payAfterRb] = await db.select().from(payments).where(eq(payments.referenceCode, refCode));
      assert.equal(payAfterRb.status, 'PENDING');
      const [profAfterRb] = await db.select().from(studentProfiles).where(eq(studentProfiles.profileUid, uid));
      assert.equal(profAfterRb.creditsDzd, 1000);

      return 'Verified raw-body byte tamper detection, unknown event type schema rejection & 100% post-insertion transaction rollback';
    });

    // ------------------------------------------------------------------
    // 15. Refusal to run against non-test databases
    // ------------------------------------------------------------------
    await runTest('15. Refusal to run against non-test databases', async () => {
      const origDbName = process.env.SQL_DB_NAME;
      const origDbTestName = process.env.SQL_DB_NAME_TEST;

      try {
        delete process.env.SQL_DB_NAME_TEST;
        process.env.SQL_DB_NAME = 'fahamni_production';

        const preflight = await checkPostgresPreflight('fahamni_production');
        assert.equal(preflight.ok, false);
        assert.equal(preflight.errorType, 'NON_TEST_DB');

        assert.throws(
          () => resolveIsolatedTestDbName(),
          (err: Error) =>
            err.message.includes('Refusing QA DB setup') &&
            err.message.includes('must be alphanumeric/underscore and end with "_test"'),
          'resolveIsolatedTestDbName must throw when database does not end with _test'
        );
      } finally {
        if (origDbName !== undefined) process.env.SQL_DB_NAME = origDbName; else delete process.env.SQL_DB_NAME;
        if (origDbTestName !== undefined) process.env.SQL_DB_NAME_TEST = origDbTestName; else delete process.env.SQL_DB_NAME_TEST;
      }

      return 'Non-test database names strictly refused before establishing database query pools or inserting records';
    });

    console.log(`\nALL ${results.length} FINANCIAL SECURITY TESTS PASSED.`);
  } finally {
    if (origPaymentSecret === undefined) delete process.env.PAYMENT_WEBHOOK_SECRET;
    else process.env.PAYMENT_WEBHOOK_SECRET = origPaymentSecret;

    if (origChargilySecret === undefined) delete process.env.CHARGILY_WEBHOOK_SECRET;
    else process.env.CHARGILY_WEBHOOK_SECRET = origChargilySecret;

    if (origChargilyKey === undefined) delete process.env.CHARGILY_API_KEY;
    else process.env.CHARGILY_API_KEY = origChargilyKey;

    if (origChargilyMode === undefined) delete process.env.CHARGILY_MODE;
    else process.env.CHARGILY_MODE = origChargilyMode;

    if (origAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = origAppUrl;

    const allUids = Array.from(trackedUids);
    await cleanupEphemeralStudents(allUids);

    if (allUids.length > 0) {
      const remainingProfiles = await db
        .select({ uid: profiles.uid })
        .from(profiles)
        .where(inArray(profiles.uid, allUids));
      assert.equal(remainingProfiles.length, 0, 'All ephemeral test profiles and dependent rows must be cleaned up 100%');
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Financial security test suite failed:', err);
    process.exit(1);
  });
