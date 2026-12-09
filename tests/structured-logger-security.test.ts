import 'dotenv/config';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import {
  getCorrelationId,
  logger,
  redactSensitiveText,
  redactSensitiveValue,
  runWithRequestContext,
} from '../src/lib/logger.ts';
import { handleApiRouteError } from '../src/routes/routeErrorHandler.ts';

let passedCount = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passedCount += 1;
  process.stdout.write('OK\n');
}

function mockExpressResponse() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: any = null;

  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: any) {
      jsonBody = body;
      return res;
    },
    get statusCode() {
      return statusCode;
    },
    get jsonBody() {
      return jsonBody;
    },
    get headers() {
      return headers;
    },
  };
  return res as unknown as Response & { statusCode: number; jsonBody: any; headers: Record<string, string> };
}

async function main() {
  console.log('=== [STRUCTURED LOGGER & API ERROR SANITIZATION] tests/structured-logger-security.test.ts ===');

  // 1. Correlation IDs appear in structured route errors
  await runTest('Correlation IDs appear in structured route errors and context', async () => {
    const testCorrelationId = 'req_qa_test_correlation_12345';
    const req = {
      method: 'GET',
      path: '/api/me',
      headers: { 'x-correlation-id': testCorrelationId },
    } as unknown as Request;

    const res = mockExpressResponse();

    runWithRequestContext(
      {
        correlationId: testCorrelationId,
        method: req.method,
        path: req.path,
      },
      () => {
        assert.equal(getCorrelationId(), testCorrelationId);

        const error = new Error('Database connection reset during query execution.');
        handleApiRouteError(res, req, error, 'Unable to process account request.');

        assert.equal(res.statusCode, 500);
        assert.equal(res.jsonBody?.correlationId, testCorrelationId);
        assert.equal(res.jsonBody?.error, 'Unable to process account request.');
      }
    );
  });

  // 2. Token / API-key-like strings are redacted
  await runTest('Token and API-key-like strings are redacted from logged text and objects', async () => {
    const rawBearer = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1aWQiOiJxcWExMjMifQ';
    const rawGeminiKey = 'AIzaSyD-1234567890abcdef1234567890';
    const rawSecretKey = 'sk-live-1234567890abcdef1234567890';

    const redactedText = redactSensitiveText(
      `User authenticated with ${rawBearer} using key ${rawGeminiKey} and secret ${rawSecretKey}`
    );

    assert.ok(!redactedText.includes(rawBearer));
    assert.ok(!redactedText.includes(rawGeminiKey));
    assert.ok(!redactedText.includes(rawSecretKey));
    assert.ok(redactedText.includes('Bearer [REDACTED]'));
    assert.ok(redactedText.includes('[REDACTED_API_KEY]'));
    assert.ok(redactedText.includes('[REDACTED_SECRET_KEY]'));
  });

  // 3. SQL credentials and raw secret values do not appear in logs
  await runTest('SQL credentials and sensitive object keys are redacted from logs', async () => {
    const sensitiveObj = {
      sql_password: 'postgres_super_secret_password_123',
      gemini_api_key: 'AIzaSyD-999999999999999999999',
      chargily_webhook_secret: 'secret_chargily_live_key',
      dbUrl: 'postgresql://admin:super_secret@127.0.0.1:5432/fahamni',
      safeField: 'BAC 2024 Mathématiques',
    };

    const redacted = redactSensitiveValue(sensitiveObj) as Record<string, unknown>;

    assert.equal(redacted.sql_password, '[REDACTED]');
    assert.equal(redacted.gemini_api_key, '[REDACTED]');
    assert.equal(redacted.chargily_webhook_secret, '[REDACTED]');
    assert.equal(redacted.dbUrl, 'postgresql://[REDACTED]');
    assert.equal(redacted.safeField, 'BAC 2024 Mathématiques');
  });

  // 4. Unexpected route errors remain HTTP 500 with a sanitized public message
  await runTest('Unexpected route errors remain HTTP 500 with sanitized public response', async () => {
    const req = {
      method: 'POST',
      path: '/api/tutor/solve',
      headers: {},
    } as unknown as Request;

    const res = mockExpressResponse();

    const dbError = new Error(
      `FATAL: SELECT * FROM profiles WHERE password_hash = 'secret123' AND token = 'Bearer abc'`
    );

    handleApiRouteError(res, req, dbError, {
      fallbackMessage: 'Unable to process AI resolution right now.',
      fallbackCode: 'AI_SOLVE_FAILED',
    });

    assert.equal(res.statusCode, 500);
    assert.equal(res.jsonBody?.error, 'Unable to process AI resolution right now.');
    assert.equal(res.jsonBody?.code, 'AI_SOLVE_FAILED');
    assert.ok(!JSON.stringify(res.jsonBody).includes('FATAL:'));
    assert.ok(!JSON.stringify(res.jsonBody).includes('secret123'));
    assert.ok(!JSON.stringify(res.jsonBody).includes('SELECT * FROM'));
  });

  console.log(`\nALL ${passedCount}/${passedCount} STRUCTURED LOGGER SECURITY TESTS PASSED.`);
}

main().catch((err) => {
  console.error('Structured Logger security test failed:', err);
  process.exit(1);
});
