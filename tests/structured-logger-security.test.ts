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

  // 4. Unexpected route errors remain HTTP 500 with a sanitized public message and zero raw stack traces
  await runTest('Unexpected route errors remain HTTP 500 with sanitized public response and zero raw stack traces', async () => {
    const req = {
      method: 'POST',
      path: '/api/tutor/solve',
      headers: { 'x-correlation-id': 'req_error_sanitization_123' },
    } as unknown as Request;

    const res = mockExpressResponse();

    const dbError = new Error(
      `FATAL: SELECT * FROM profiles WHERE password_hash = 'secret123' AND token = 'Bearer abc'`
    );
    dbError.stack = 'Error: FATAL at /home/user/app/src/db/users.ts:123:45';

    runWithRequestContext(
      { correlationId: 'req_error_sanitization_123', method: 'POST', path: '/api/tutor/solve' },
      () => {
        handleApiRouteError(res, req, dbError, {
          fallbackMessage: 'Unable to process AI resolution right now.',
          fallbackCode: 'AI_SOLVE_FAILED',
        });
      }
    );

    assert.equal(res.statusCode, 500);
    assert.equal(res.jsonBody?.error, 'Unable to process AI resolution right now.');
    assert.equal(res.jsonBody?.code, 'AI_SOLVE_FAILED');
    assert.equal(res.jsonBody?.correlationId, 'req_error_sanitization_123');
    assert.equal(res.jsonBody?.stack, undefined, 'Client error response must never contain raw stack trace');

    const jsonStr = JSON.stringify(res.jsonBody);
    assert.ok(!jsonStr.includes('FATAL:'));
    assert.ok(!jsonStr.includes('secret123'));
    assert.ok(!jsonStr.includes('SELECT * FROM'));
    assert.ok(!jsonStr.includes('src/db/users.ts'));
  });

  // 5. Scan application log payloads for forbidden fields
  await runTest('Scan application log payloads for forbidden fields and verify complete redaction', async () => {
    const forbiddenPayload = {
      authorization: 'Bearer secret_token_value_123456',
      cookie: 'session_id=secret_cookie_value_99999',
      password: 'my_super_secret_password',
      token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1aWQiOiJxcWExMjMifQ',
      apiKey: 'AIzaSyD-1234567890abcdef1234567890',
      secret: 'sk-live-1234567890abcdef1234567890',
      dbUrl: 'postgresql://admin:postgres_pass_999@10.0.0.5:5432/fahamni_prod',
    };

    const redacted = redactSensitiveValue(forbiddenPayload) as Record<string, unknown>;
    const redactedStr = JSON.stringify(redacted);

    // Verify ZERO raw secrets appear in redacted log payload
    assert.ok(!redactedStr.includes('secret_token_value_123456'));
    assert.ok(!redactedStr.includes('secret_cookie_value_99999'));
    assert.ok(!redactedStr.includes('my_super_secret_password'));
    assert.ok(!redactedStr.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));
    assert.ok(!redactedStr.includes('AIzaSyD-1234567890abcdef1234567890'));
    assert.ok(!redactedStr.includes('sk-live-1234567890abcdef1234567890'));
    assert.ok(!redactedStr.includes('postgres_pass_999'));
  });

  // 6. Health & readiness endpoints never leak database passwords or internal hostnames
  await runTest('Health & readiness endpoints never leak passwords, secrets, or internal hostnames', async () => {
    const { registerHealthAndReadinessRoutes } = await import('../src/middleware/httpSecurity.ts');
    const { validateStartupEnvironment } = await import('../src/lib/envConfig.ts');
    const express = (await import('express')).default;
    const http = (await import('node:http')).default;

    const app = express();
    let isDraining = false;
    let isDbHealthy = true;

    const config = validateStartupEnvironment({
      NODE_ENV: 'test',
      SQL_HOST: '10.0.0.5',
      SQL_USER: 'fahamni_user',
      SQL_PASSWORD: 'super_secret_db_password_123',
      SQL_DB_NAME: 'fahamni_test',
    });

    registerHealthAndReadinessRoutes(app, {
      config,
      isShuttingDown: () => isDraining,
      checkDbReadiness: async () => ({
        ok: isDbHealthy,
        latencyMs: 5,
        pool: { maxPoolSize: 15, totalCount: 2, idleCount: 2, waitingCount: 0 },
        reason: isDbHealthy ? undefined : 'DATABASE_UNAVAILABLE',
      }),
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // Test liveness probe /api/health
      const livenessRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(livenessRes.status, 200);
      const livenessBody = await livenessRes.json();
      const livenessStr = JSON.stringify(livenessBody);
      assert.ok(!livenessStr.includes('super_secret_db_password_123'), 'Health probe must never leak DB password');
      assert.ok(!livenessStr.includes('10.0.0.5'), 'Health probe must never leak internal hostnames');

      // Test readiness probe when DB is healthy (200)
      const readyOkRes = await fetch(`${baseUrl}/api/ready`);
      assert.equal(readyOkRes.status, 200);

      // Test readiness probe when DB is down (503)
      isDbHealthy = false;
      const readyDownRes = await fetch(`${baseUrl}/api/ready`);
      assert.equal(readyDownRes.status, 503);
      const readyDownBody = await readyDownRes.json();
      assert.equal(readyDownBody.status, 'degraded');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 7. Browser source code variable isolation scan
  await runTest('No server-only environment variables are referenced in browser client imports', async () => {
    const fs = (await import('node:fs')).default;
    const path = (await import('node:path')).default;

    const srcDir = path.resolve(process.cwd(), 'src');
    const clientDirs = [
      path.join(srcDir, 'components'),
      path.join(srcDir, 'views'),
      path.join(srcDir, 'lib'),
    ];

    const serverOnlyEnvVars = [
      'SQL_PASSWORD',
      'SQL_ADMIN_PASSWORD',
      'CHARGILY_API_KEY',
      'CHARGILY_WEBHOOK_SECRET',
      'PAYMENT_WEBHOOK_SECRET',
      'ADMIN_BOOTSTRAP_TOKEN',
    ];

    function scanFiles(dir: string): string[] {
      if (!fs.existsSync(dir)) return [];
      const results: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          results.push(...scanFiles(full));
        } else if (entry.isFile() && (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx'))) {
          results.push(full);
        }
      }
      return results;
    }

    const clientFiles = clientDirs
      .flatMap(scanFiles)
      .filter(
        (f) =>
          !f.endsWith('envConfig.ts') &&
          !f.endsWith('firebase-admin.ts') &&
          !f.endsWith('logger.ts') &&
          !f.endsWith('server.ts')
      );
    assert.ok(clientFiles.length >= 10, 'Must scan client components, views, and lib files');

    for (const file of clientFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const envVar of serverOnlyEnvVars) {
        assert.equal(
          content.includes(envVar),
          false,
          `Client file ${file} must not reference server-only environment variable ${envVar}`
        );
      }
    }
  });

  console.log(`\nALL ${passedCount}/${passedCount} STRUCTURED LOGGER SECURITY TESTS PASSED.`);
}

main().catch((err) => {
  console.error('Structured Logger security test failed:', err);
  process.exit(1);
});
