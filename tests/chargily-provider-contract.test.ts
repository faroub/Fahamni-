import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import {
  ensureQaEnvironmentDefaults,
  initializeQaEnvironmentAndPreflight,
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
  initiateWalletTopUp,
  settleVerifiedPaymentEvent,
} from '../src/db/subscriptions.ts';
import {
  computeChargilyWebhookSignature,
  createExternalCheckoutSession,
  verifyAndParsePaymentWebhook,
} from '../src/services/paymentGateway.ts';

const trackedUids = new Set<string>();

async function createEphemeralStudent(initialCreditsDzd: number) {
  const uid = `chg-contract-${crypto.randomUUID()}`;
  const email = `${uid}@fahamni.test`;

  trackedUids.add(uid);

  await db.insert(profiles).values({
    uid,
    email,
    fullName: 'Chargily Contract Test Student',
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

  await db.delete(walletLedgerEntries).where(inArray(walletLedgerEntries.profileUid, uids));
  await db.delete(auditLogs).where(inArray(auditLogs.actorUid, uids));
  await db.delete(payments).where(inArray(payments.profileUid, uids));
  await db.delete(subscriptions).where(inArray(subscriptions.profileUid, uids));
  await db.delete(studentProfiles).where(inArray(studentProfiles.profileUid, uids));
  await db.delete(profiles).where(inArray(profiles.uid, uids));
}

async function runTest(name: string, fn: () => Promise<string | void>) {
  try {
    const details = await fn();
    console.log(`PASS: Chargily Contract — ${name}${details ? ` (${details})` : ''}`);
  } catch (err) {
    console.error(`FAIL: Chargily Contract — ${name}:`, err);
    throw err;
  }
}

async function main() {
  console.log('=== [CHARGILY CONTRACT] tests/chargily-provider-contract.test.ts ===');
  await initializeQaEnvironmentAndPreflight();
  await setupIsolatedQaDatabase();

  const chargilySecret = `test_wh_secret_${crypto.randomBytes(8).toString('hex')}`;
  process.env.CHARGILY_MODE = 'test';
  process.env.CHARGILY_API_KEY = `test_sk_key_${crypto.randomBytes(8).toString('hex')}`;
  process.env.CHARGILY_WEBHOOK_SECRET = chargilySecret;

  try {
    // 1. Fixture-based tests: checkout.paid, checkout.failed, checkout.canceled, checkout.expired
    await runTest('Parse representative Chargily Pay V2 webhook event fixtures', async () => {
      const uid = await createEphemeralStudent(1000);

      const makePayload = (type: string, status: string, currency = 'dzd') =>
        JSON.stringify({
          id: `evt_fixture_${type}_${crypto.randomUUID().slice(0, 8)}`,
          type,
          data: {
            id: `chk_fixture_${crypto.randomUUID().slice(0, 8)}`,
            amount: 2000,
            currency,
            status,
            mode: 'test',
            livemode: false,
            pass_fees_to_customer: 0,
            created_at: Math.floor(Date.now() / 1000),
            updated_at: Math.floor(Date.now() / 1000),
            metadata: {
              referenceCode: 'FAH-TOP-FIX1',
              customerUid: uid,
            },
          },
        });

      // checkout.paid -> COMPLETED
      const paidPayload = makePayload('checkout.paid', 'paid', 'dzd');
      const paidRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(paidPayload),
        headers: { signature: computeChargilyWebhookSignature(paidPayload, chargilySecret) },
      });
      assert.equal(paidRes.ok, true);
      if (paidRes.ok) {
        assert.equal(paidRes.event.verifiedStatus, 'COMPLETED');
        assert.equal(paidRes.event.amountDzd, 2000);
        assert.equal(paidRes.event.currency, 'DZD');
      }

      // checkout.failed -> FAILED
      const failedPayload = makePayload('checkout.failed', 'failed');
      const failedRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(failedPayload),
        headers: { signature: computeChargilyWebhookSignature(failedPayload, chargilySecret) },
      });
      assert.equal(failedRes.ok, true);
      if (failedRes.ok) {
        assert.equal(failedRes.event.verifiedStatus, 'FAILED');
      }

      // checkout.canceled -> CANCELLED
      const canceledPayload = makePayload('checkout.canceled', 'canceled');
      const canceledRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(canceledPayload),
        headers: { signature: computeChargilyWebhookSignature(canceledPayload, chargilySecret) },
      });
      assert.equal(canceledRes.ok, true);
      if (canceledRes.ok) {
        assert.equal(canceledRes.event.verifiedStatus, 'CANCELLED');
      }

      // checkout.expired -> CANCELLED
      const expiredPayload = makePayload('checkout.expired', 'expired');
      const expiredRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(expiredPayload),
        headers: { signature: computeChargilyWebhookSignature(expiredPayload, chargilySecret) },
      });
      assert.equal(expiredRes.ok, true);
      if (expiredRes.ok) {
        assert.equal(expiredRes.event.verifiedStatus, 'CANCELLED');
      }

      // Casing variations ("DZD", "Dzd", "dzd")
      for (const cur of ['DZD', 'Dzd', 'dzd']) {
        const curPayload = makePayload('checkout.paid', 'paid', cur);
        const curRes = verifyAndParsePaymentWebhook({
          rawBody: Buffer.from(curPayload),
          headers: { signature: computeChargilyWebhookSignature(curPayload, chargilySecret) },
        });
        assert.equal(curRes.ok, true);
        if (curRes.ok) {
          assert.equal(curRes.event.currency, 'DZD');
        }
      }

      // Regression: Chargily checkout id must populate providerCheckoutId only,
      // never providerTransactionId (no separate transaction id exists in V2 webhooks).
      const paidRes2 = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(paidPayload),
        headers: { signature: computeChargilyWebhookSignature(paidPayload, chargilySecret) },
      });
      assert.equal(paidRes2.ok, true);
      if (paidRes2.ok) {
        assert.ok(paidRes2.event.providerCheckoutId!.startsWith('chk_'), 'providerCheckoutId must be the Chargily checkout id');
        assert.equal(paidRes2.event.providerTransactionId, null, 'providerTransactionId must be null for Chargily Pay V2 webhooks');
      }

      return 'checkout.paid, failed, canceled, expired & currency casing normalized to DZD';
    });

    // 2. Malformed, missing, and invalid payload rejection
    await runTest('Reject missing data, missing metadata, floats, strings & unknown event types', async () => {
      const uid = await createEphemeralStudent(1000);

      // Missing data
      const missingDataPayload = JSON.stringify({ id: 'evt_1', type: 'checkout.paid' });
      const missingDataRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(missingDataPayload),
        headers: { signature: computeChargilyWebhookSignature(missingDataPayload, chargilySecret) },
      });
      assert.equal(missingDataRes.ok, false);

      // Missing metadata
      const missingMetaPayload = JSON.stringify({
        id: 'evt_2',
        type: 'checkout.paid',
        data: { id: 'chk_2', amount: 2000, currency: 'dzd', status: 'paid' },
      });
      const missingMetaRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(missingMetaPayload),
        headers: { signature: computeChargilyWebhookSignature(missingMetaPayload, chargilySecret) },
      });
      assert.equal(missingMetaRes.ok, false);

      // Missing checkout ID (data.id)
      const missingChkIdPayload = JSON.stringify({
        id: 'evt_3',
        type: 'checkout.paid',
        data: { amount: 2000, currency: 'dzd', status: 'paid', metadata: { referenceCode: 'FAH-1', customerUid: uid } },
      });
      const missingChkIdRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(missingChkIdPayload),
        headers: { signature: computeChargilyWebhookSignature(missingChkIdPayload, chargilySecret) },
      });
      assert.equal(missingChkIdRes.ok, false);

      // Amount as float (2000.50)
      const floatAmountPayload = JSON.stringify({
        id: 'evt_4',
        type: 'checkout.paid',
        data: { id: 'chk_4', amount: 2000.5, currency: 'dzd', status: 'paid', metadata: { referenceCode: 'FAH-1', customerUid: uid } },
      });
      const floatAmountRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(floatAmountPayload),
        headers: { signature: computeChargilyWebhookSignature(floatAmountPayload, chargilySecret) },
      });
      assert.equal(floatAmountRes.ok, false);

      // Amount as string ("2000")
      const stringAmountPayload = JSON.stringify({
        id: 'evt_5',
        type: 'checkout.paid',
        data: { id: 'chk_5', amount: '2000', currency: 'dzd', status: 'paid', metadata: { referenceCode: 'FAH-1', customerUid: uid } },
      });
      const stringAmountRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(stringAmountPayload),
        headers: { signature: computeChargilyWebhookSignature(stringAmountPayload, chargilySecret) },
      });
      assert.equal(stringAmountRes.ok, false);

      // Unknown event type ("checkout.refunded")
      const unknownTypePayload = JSON.stringify({
        id: 'evt_6',
        type: 'checkout.refunded',
        data: { id: 'chk_6', amount: 2000, currency: 'dzd', status: 'refunded', metadata: { referenceCode: 'FAH-1', customerUid: uid } },
      });
      const unknownTypeRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(unknownTypePayload),
        headers: { signature: computeChargilyWebhookSignature(unknownTypePayload, chargilySecret) },
      });
      assert.equal(unknownTypeRes.ok, false);

      // Malformed signature
      const badSigRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(missingDataPayload),
        headers: { signature: 'deadbeef12345678' },
      });
      assert.equal(badSigRes.ok, false);
      if (!badSigRes.ok) assert.equal(badSigRes.statusCode, 401);

      // Malformed JSON payload
      const malformedJsonPayload = '{ bad_json: true ';
      const malformedJsonRes = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(malformedJsonPayload),
        headers: { signature: computeChargilyWebhookSignature(malformedJsonPayload, chargilySecret) },
      });
      assert.equal(malformedJsonRes.ok, false);
      if (!malformedJsonRes.ok) assert.equal(malformedJsonRes.statusCode, 400);

      return 'Strict Zod contract enforced: floats, strings, missing fields & malformed JSON rejected';
    });

    // 3. Database settlement, duplicate replay & strict provider binding
    await runTest('Settlement, duplicate event replay & strict provider/checkout binding', async () => {
      const uid = await createEphemeralStudent(1000);

      const chkId = `chk_contract_${crypto.randomUUID().slice(0, 8)}`;
      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            id: chkId,
            checkout_url: `https://pay.chargily.net/test/checkouts/${chkId}`,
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
        globalThis.fetch = prevFetch;
      }

      const refCode = topUp.payment.referenceCode;
      const eventId = `evt_contract_${crypto.randomUUID()}`;

      const payload = JSON.stringify({
        id: eventId,
        type: 'checkout.paid',
        data: {
          id: chkId,
          amount: 2000,
          currency: 'dzd',
          status: 'paid',
          metadata: { referenceCode: refCode, customerUid: uid },
        },
      });

      const parsed = verifyAndParsePaymentWebhook({
        rawBody: Buffer.from(payload),
        headers: { signature: computeChargilyWebhookSignature(payload, chargilySecret) },
      });
      assert.equal(parsed.ok, true);
      if (!parsed.ok) throw new Error('Expected valid Chargily webhook');

      // Settles +2000 DZD (1000 -> 3000)
      const firstSettle = await settleVerifiedPaymentEvent(parsed.event);
      assert.equal(firstSettle.outcome, 'SETTLED');
      assert.equal(firstSettle.creditsDzd, 3000);

      // Duplicate replay
      const dupSettle = await settleVerifiedPaymentEvent(parsed.event);
      assert.equal(dupSettle.outcome, 'DUPLICATE_EVENT');
      assert.equal(dupSettle.replayed, true);

      // Verify wallet balance is exactly 3000 DZD and 1 ledger row
      const [profile] = await db.select().from(studentProfiles).where(eq(studentProfiles.profileUid, uid));
      assert.equal(profile.creditsDzd, 3000);

      const ledger = await db.select().from(walletLedgerEntries).where(eq(walletLedgerEntries.profileUid, uid));
      assert.equal(ledger.length, 1);

      return 'Settled +2000 DZD atomically; replayed duplicate event safely without double credit';
    });

    // 4. Optional manually enabled sandbox test against Chargily Pay test mode
    await runTest('Optional Chargily test-mode API sandbox check', async () => {
      const sandboxKey = process.env.CHARGILY_TEST_MODE_API_KEY?.trim();

      if (!sandboxKey) {
        return 'SKIPPED: CHARGILY_TEST_MODE_API_KEY not configured in environment';
      }

      const uid = await createEphemeralStudent(1000);
      const testEnv = {
        CHARGILY_MODE: 'test',
        CHARGILY_API_KEY: sandboxKey,
        CHARGILY_WEBHOOK_SECRET: 'test_wh_sandbox_secret',
        APP_URL: 'https://fahamni.example.dz',
      };

      const liveSandboxSession = await createExternalCheckoutSession(
        {
          referenceCode: `FAH-SANDBOX-${crypto.randomUUID().slice(0, 8)}`,
          profileUid: uid,
          paymentPurpose: 'WALLET_TOPUP',
          amountDzd: 1000,
          paymentMethod: 'EDAHABIA',
          description: 'Live sandbox contract check',
        },
        { env: testEnv }
      );

      assert.equal(liveSandboxSession.configured, true);
      assert.ok(liveSandboxSession.checkoutId, 'Sandbox session creation must return a checkout ID');
      assert.ok(liveSandboxSession.checkoutUrl?.includes('chargily.net'), 'Sandbox checkout URL must target chargily.net');

      return `Live sandbox checkout created successfully: ID=${liveSandboxSession.checkoutId}`;
    });

    console.log('ALL CHARGILY PROVIDER CONTRACT CHECKS PASSED.');
  } finally {
    const allUids = Array.from(trackedUids);
    await cleanupEphemeralStudents(allUids);

    if (allUids.length > 0) {
      const remainingProfiles = await db
        .select({ uid: profiles.uid })
        .from(profiles)
        .where(inArray(profiles.uid, allUids));
      assert.equal(remainingProfiles.length, 0, 'All ephemeral student test profiles must be cleaned up');
    }
  }
}

main().catch((err) => {
  console.error('Chargily provider contract test failed:', err);
  process.exit(1);
});
