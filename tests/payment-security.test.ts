import 'dotenv/config';
import assert from 'node:assert/strict';
import {
  createExternalCheckoutSession,
  PaymentGatewayError,
} from '../src/services/paymentGateway.ts';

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

  console.log(`\nALL ${passedCount}/${passedCount} PAYMENT GATEWAY SECURITY TESTS PASSED.`);
}

main().catch((err) => {
  console.error('Payment security test failed:', err);
  process.exit(1);
});
