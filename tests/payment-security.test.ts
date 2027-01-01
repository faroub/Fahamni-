import 'dotenv/config';
import assert from 'node:assert/strict';
import {
  createExternalCheckoutSession,
  PaymentGatewayError,
  computeTimestampedWebhookSignature,
} from '../src/services/paymentGateway.ts';
import { onRequestPost as paymentWebhook } from '../functions/api/payments/webhook.ts';

let passedCount = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passedCount += 1;
  process.stdout.write('OK\n');
}

const testEnv: NodeJS.ProcessEnv = {
  CHARGILY_MODE: 'test',
  CHARGILY_API_KEY: 'test_sk_sample1234567890',
  CHARGILY_WEBHOOK_SECRET: 'test_wh_sample1234567890',
  APP_URL: 'https://fahamni.example.dz',
};

const baseInput = {
  referenceCode: 'FAH-PAY-SECURITY-101',
  profileUid: 'student_qa_123',
  paymentPurpose: 'WALLET_TOPUP' as const,
  amountDzd: 1500,
  paymentMethod: 'EDAHABIA' as const,
  description: 'Test Wallet Top Up',
};

// ---------------------------------------------------------------------------
// Mock D1 database supporting both the Drizzle D1 driver (db/tx select, insert,
// update, run, all, first) and the raw env.DB.prepare used by claimEvent.
// ---------------------------------------------------------------------------
class MockD1Db {
  statements: Array<{ sql: string; params: unknown[] }> = [];
  throwSql: string | null = null;
  paymentRow: any = null;

  prepare(sql: string) {
    const db = this;
    const s = sql.toLowerCase();
    const stmt: any = {
      _lastParams: [] as unknown[],
      bind: (...params: unknown[]) => {
        this.statements.push({ sql, params });
        stmt._lastParams = params;
        return stmt;
      },
      async run() {
        if (db.throwSql && (sql.includes(db.throwSql) || stmt._lastParams.some((p: unknown) => String(p).includes(db.throwSql)))) throw new Error('simulated settlement failure');
        return { success: true, meta: { changes: 1 } };
      },
      async first() {
        if (db.throwSql && (sql.includes(db.throwSql) || stmt._lastParams.some((p: unknown) => String(p).includes(db.throwSql)))) throw new Error('simulated settlement failure');
        if (s.includes('payment_webhook_events')) return null;
        if (s.includes('subscriptions')) return null;
        if (s.includes('payments')) return db.paymentRow;
        return null;
      },
      async all() {
        if (db.throwSql && (sql.includes(db.throwSql) || stmt._lastParams.some((p: unknown) => String(p).includes(db.throwSql)))) throw new Error('simulated settlement failure');
        const rows = s.includes('payments') ? [db.paymentRow] : [];
        return { results: rows };
      },
      raw() {
        if (db.throwSql && (sql.includes(db.throwSql) || stmt._lastParams.some((p: unknown) => String(p).includes(db.throwSql)))) throw new Error('simulated settlement failure');
        // Drizzle D1 uses positional arrays when fields are present (SELECT/RETURNING).
        // Return rows in payments table column order so mapResultRow can map them.
        if (s.includes('payments') && (s.includes('select') || s.includes('returning'))) {
          const pr = db.paymentRow;
          if (!pr) return [];
          const now = new Date().toISOString();
          return [[
            pr.id ?? 1,
            pr.profileUid ?? 'student_qa_123',
            pr.subscriptionId ?? null,
            pr.paymentPurpose ?? 'SUBSCRIPTION',
            pr.intendedPlanTier ?? 'STUDENT_PRO',
            pr.intendedBillingCycle ?? 'MONTHLY',
            pr.amountDzd ?? 0,
            pr.currency ?? 'DZD',
            pr.provider ?? 'EDAHABIA',
            pr.externalProvider ?? 'UNCONFIGURED_GATEWAY',
            pr.referenceCode ?? null,
            pr.idempotencyKey ?? null,
            pr.providerCheckoutId ?? null,
            pr.providerTransactionId ?? null,
            pr.checkoutUrl ?? null,
            pr.status ?? 'PENDING',
            pr.failureReason ?? null,
            pr.metadataJson ?? '{}',
            pr.settledAt ?? null,
            pr.createdAt ?? now,
            pr.updatedAt ?? now,
          ]];
        }
        return [];
      },
    };
    return stmt;
  }
  async batch() { return []; }
  async exec() { return { success: true }; }
}

const WEBHOOK_SECRET = 'test_secret_1';

function signedRequest(body: any) {
  const rawBody = JSON.stringify(body);
  const ts = Math.floor(Date.now() / 1000);
  const sig = computeTimestampedWebhookSignature(Buffer.from(rawBody), ts, WEBHOOK_SECRET);
  return new Request('https://api.fahamni.test/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-fahamni-timestamp': String(ts),
      'x-fahamni-signature': sig,
    },
    body: rawBody,
  });
}

function makeContext(mockDb: MockD1Db, request: Request) {
  return {
    request,
    env: { DB: mockDb, PAYMENT_WEBHOOK_SECRET: WEBHOOK_SECRET } as any,
    waitUntil: () => {},
    passThroughOnException: () => {},
  } as any;
}

async function callWebhook(mockDb: MockD1Db, body: any) {
  const res = await paymentWebhook(makeContext(mockDb, signedRequest(body)));
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

const subscriptionPaymentRow = {
  id: 1,
  profileUid: 'student_qa_123',
  paymentPurpose: 'SUBSCRIPTION',
  intendedPlanTier: 'STUDENT_PRO',
  intendedBillingCycle: 'MONTHLY',
  amountDzd: 12000,
  currency: 'DZD',
  status: 'PENDING',
  providerCheckoutId: null,
  providerTransactionId: null,
  referenceCode: 'REF-SEC-1',
  externalProvider: 'CHARGILY_PAY',
  provider: 'CHARGILY_PAY',
};

const completedSubscriptionBody = {
  eventId: 'evt-sec-1',
  eventType: 'payment.completed',
  referenceCode: 'REF-SEC-1',
  providerTransactionId: 'txn-sec-1',
  status: 'COMPLETED',
  amountDzd: 12000,
  currency: 'DZD',
  customerUid: 'student_qa_123',
  intendedPlanTier: 'STUDENT_PRO',
  intendedBillingCycle: 'MONTHLY',
};

function findSubscriptionWrite(mockDb: MockD1Db) {
  return mockDb.statements.find(
    (s) => {
      const lower = s.sql.toLowerCase();
      return lower.includes('subscriptions') &&
        (lower.includes('insert into') || lower.includes('update '));
    }
  );
}

function isAboutThirtyDaysOut(ms: number, nowMs: number) {
  const expected = nowMs + 30 * 24 * 60 * 60 * 1000;
  return Math.abs(ms - expected) < 60_000;
}

async function main() {
  console.log('=== [PAYMENT GATEWAY SECURITY & SANITIZATION] tests/payment-security.test.ts ===');

  // 1. ECONNRESET handling
  await runTest('ECONNRESET returns sanitized PAYMENT_GATEWAY_UNAVAILABLE error with zero raw network info', async () => {
    const res = await createExternalCheckoutSession(baseInput, {
      env: testEnv,
      fetchImpl: (async () => {
        const err = new Error('read ECONNRESET at TCP.onStreamRead (node:internal/stream_base_commons:217:20)');
        (err as any).code = 'ECONNRESET';
        throw err;
      }) as typeof fetch,
    });

    assert.equal(res.checkoutUrl, null);
    assert.ok(res.error);
    assert.ok(!res.error.includes('ECONNRESET'));
    assert.ok(!res.error.includes('TCP.onStreamRead'));
    assert.equal(res.error, 'Le service de paiement DZD est temporairement indisponible. Le paiement reste en attente.');
  });

  // 2. Timeout handling
  await runTest('Gateway timeout returns sanitized PAYMENT_GATEWAY_TIMEOUT error', async () => {
    const res = await createExternalCheckoutSession(baseInput, {
      env: testEnv,
      timeoutMs: 20,
      fetchImpl: (async () => {
        const err = new Error('EXTERNAL_CHECKOUT_TIMEOUT_20MS');
        err.name = 'TimeoutError';
        throw err;
      }) as typeof fetch,
    });

    assert.equal(res.checkoutUrl, null);
    assert.ok(res.error);
    assert.equal(res.error, 'Le service de paiement a expiré. Veuillez réessayer.');
  });

  // 3. DNS failure (ENOTFOUND)
  await runTest('DNS failure (ENOTFOUND) returns sanitized PAYMENT_GATEWAY_UNAVAILABLE error without host leak', async () => {
    const res = await createExternalCheckoutSession(baseInput, {
      env: testEnv,
      fetchImpl: (async () => {
        const err = new Error('getaddrinfo ENOTFOUND pay.chargily.net');
        (err as any).code = 'ENOTFOUND';
        throw err;
      }) as typeof fetch,
    });

    assert.equal(res.checkoutUrl, null);
    assert.ok(res.error);
    assert.ok(!res.error.includes('pay.chargily.net'));
    assert.ok(!res.error.includes('ENOTFOUND'));
    assert.equal(res.error, 'Le service de paiement DZD est temporairement indisponible. Le paiement reste en attente.');
  });

  // 4. HTTP 401 from provider
  await runTest('HTTP 401 from provider returns sanitized PAYMENT_CONFIGURATION_ERROR without raw 401 text', async () => {
    const res = await createExternalCheckoutSession(baseInput, {
      env: testEnv,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ message: 'Unauthenticated API Key' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    });

    assert.equal(res.checkoutUrl, null);
    assert.ok(res.error);
    assert.ok(!res.error.includes('Unauthenticated API Key'));
    assert.equal(res.error, 'La configuration de la passerelle de paiement DZD est invalide.');
  });

  // 5. HTTP 500 from provider
  await runTest('HTTP 500 from provider returns sanitized PAYMENT_GATEWAY_UNAVAILABLE error', async () => {
    const res = await createExternalCheckoutSession(baseInput, {
      env: testEnv,
      fetchImpl: (async () =>
        new Response(JSON.stringify({ error: 'Internal Server Error in Chargily backend' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch,
    });

    assert.equal(res.checkoutUrl, null);
    assert.ok(res.error);
    assert.ok(!res.error.includes('Chargily backend'));
    assert.equal(res.error, 'Le service de paiement DZD est temporairement indisponible. Le paiement reste en attente.');
  });

  // 6. Malformed provider JSON
  await runTest('Malformed provider JSON returns sanitized PAYMENT_GATEWAY_INVALID_RESPONSE error', async () => {
    const res = await createExternalCheckoutSession(baseInput, {
      env: testEnv,
      fetchImpl: (async () =>
        new Response('<html><body>502 Bad Gateway Proxy Error</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        })) as typeof fetch,
    });

    assert.equal(res.checkoutUrl, null);
    assert.ok(res.error);
    assert.ok(!res.error.includes('Bad Gateway Proxy Error'));
    assert.equal(res.error, 'Réponse invalide de la passerelle de paiement DZD.');
  });

  // 7. Invalid checkout URL from provider
  await runTest('Invalid checkout URL returned by provider returns PAYMENT_GATEWAY_INVALID_RESPONSE', async () => {
    const res = await createExternalCheckoutSession(baseInput, {
      env: testEnv,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            id: 'chk_fake',
            checkout_url: 'https://evil-hacker.example.com/steal-card',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch,
    });

    assert.equal(res.checkoutUrl, null);
    assert.ok(res.error);
    assert.ok(!res.error.includes('evil-hacker.example.com'));
    assert.equal(res.error, 'Réponse invalide de la passerelle de paiement DZD.');
  });

  // 8. Thrown string rather than Error instance
  await runTest('Thrown string exception is caught safely and sanitized', async () => {
    const res = await createExternalCheckoutSession(baseInput, {
      env: testEnv,
      fetchImpl: (async () => {
        throw 'Raw string exception with secret_key=12345';
      }) as typeof fetch,
    });

    assert.equal(res.checkoutUrl, null);
    assert.ok(res.error);
    assert.ok(!res.error.includes('secret_key'));
    assert.equal(res.error, 'Le service de paiement DZD est temporairement indisponible. Le paiement reste en attente.');
  });

  // 9. PaymentGatewayError class instantiation
  await runTest('PaymentGatewayError domain class formats status code and error code correctly', async () => {
    const err = new PaymentGatewayError('Timeout', 503, 'PAYMENT_GATEWAY_TIMEOUT');
    assert.equal(err.statusCode, 503);
    assert.equal(err.code, 'PAYMENT_GATEWAY_TIMEOUT');
    assert.equal(err.message, 'Timeout');
  });

  // 10. Webhook: settled MONTHLY subscription sets currentPeriodEnd ~30 days out.
  await runTest('webhook: settled MONTHLY subscription sets currentPeriodEnd ~30 days out', async () => {
    const mock = new MockD1Db();
    mock.paymentRow = subscriptionPaymentRow;
    const nowMs = Date.now();
    const { status, json } = await callWebhook(mock, completedSubscriptionBody);
    assert.equal(status, 200, `expected 200, got ${status} ${JSON.stringify(json)}`);
    const stmt = findSubscriptionWrite(mock);
    assert.ok(stmt, 'expected a subscriptions INSERT/UPDATE statement to be issued');
    const params = stmt.params;
    const hasPeriodEnd = params.some((p: unknown) => {
      if (typeof p !== 'string') return false;
      const ms = Date.parse(p);
      return Number.isFinite(ms) && isAboutThirtyDaysOut(ms, nowMs);
    });
    assert.ok(hasPeriodEnd, `subscription write did not set currentPeriodEnd ~30d out (params: ${JSON.stringify(params)})`);
    assert.ok(mock.statements.some((s) => s.sql.toLowerCase().includes('current_period_end')), 'expected current_period_end to be written');
  });

  // 11. Webhook: settlement exception drops the claim (not REJECTED) and returns 500;
  //     a second delivery of the same event settles successfully.
  await runTest('webhook: failed settlement is retried; second delivery settles', async () => {
    const mock1 = new MockD1Db();
    mock1.paymentRow = subscriptionPaymentRow;
    mock1.throwSql = 'COMPLETED'; // make the payments->COMPLETED update throw
    const r1 = await callWebhook(mock1, completedSubscriptionBody);
    assert.equal(r1.status, 500, `expected 500 on first delivery, got ${r1.status} ${JSON.stringify(r1.json)}`);

    const mock2 = new MockD1Db();
    mock2.paymentRow = subscriptionPaymentRow;
    const r2 = await callWebhook(mock2, completedSubscriptionBody);
    assert.equal(r2.status, 200, `expected 200 on second delivery, got ${r2.status} ${JSON.stringify(r2.json)}`);
    const stmt = findSubscriptionWrite(mock2);
    assert.ok(stmt, 'second delivery did not write the subscription');
    const nowMs = Date.now();
    const params = stmt.params;
    const hasPeriodEnd = params.some((p: unknown) => {
      if (typeof p !== 'string') return false;
      const ms = Date.parse(p);
      return Number.isFinite(ms) && isAboutThirtyDaysOut(ms, nowMs);
    });
    assert.ok(hasPeriodEnd, `re-delivered subscription write did not set currentPeriodEnd (params: ${JSON.stringify(params)})`);
  });

  console.log(`\nALL ${passedCount}/${passedCount} PAYMENT GATEWAY SECURITY TESTS PASSED.`);
}

main().catch((err) => {
  console.error('Payment security test failed:', err);
  process.exit(1);
});
