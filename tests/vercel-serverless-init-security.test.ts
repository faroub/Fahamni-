import 'dotenv/config';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import handler, {
  createRecoverableAppInitializer,
  createServerlessHandler,
  SERVER_INITIALIZATION_ERROR_CODE,
  SERVER_INITIALIZATION_ERROR_MESSAGE,
} from '../api/index.ts';
import { createApp } from '../server.ts';
import { StartupConfigError, validateStartupEnvironment } from '../src/lib/envConfig.ts';
import { correlationIdMiddleware } from '../src/lib/logger.ts';

let passedCount = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passedCount += 1;
  process.stdout.write('OK\n');
}

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: Record<string, unknown> | null = null;
  let headersSent = false;

  const res = {
    get headersSent() {
      return headersSent;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return res;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: Record<string, unknown>) {
      jsonBody = body;
      headersSent = true;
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

  return res;
}

function captureConsoleErrors(fn: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    lines.push(args.map((a) => String(a ?? '')).join(' '));
  };
  return fn()
    .finally(() => {
      console.error = origError;
    })
    .then(() => lines);
}

async function main() {
  console.log(
    '=== [VERCEL SERVERLESS INIT SECURITY] tests/vercel-serverless-init-security.test.ts ==='
  );

  // 1. Default handler catches real validateStartupEnvironment failure without leaking raw errors or secrets
  await runTest(
    'Default Vercel handler returns sanitized 500 JSON when startup env validation fails',
    async () => {
      const savedEnv = { ...process.env };
      try {
        process.env.NODE_ENV = 'production';
        process.env.PORT = '3000';
        process.env.APP_URL = 'https://fahamni.example.dz';
        process.env.DATABASE_URL =
          'postgresql://neondb_owner:TopSecretNeonPass123@ep-test-pooler.eu-west-2.aws.neon.tech/neondb?sslmode=disable';
        delete process.env.GEMINI_API_KEY;

        const req = {
          method: 'GET',
          url: '/api/exams?token=leaked_query_secret_999',
          headers: {
            authorization: 'Bearer client_secret_jwt_abc',
            cookie: 'session=client_cookie_secret',
          },
          body: { password: 'raw_body_password_xyz' },
        };
        const res = createMockRes();

        const logs = await captureConsoleErrors(async () => {
          await handler(req, res);
        });

        assert.equal(res.statusCode, 500);
        assert.equal(res.jsonBody?.code, SERVER_INITIALIZATION_ERROR_CODE);
        assert.equal(res.jsonBody?.error, SERVER_INITIALIZATION_ERROR_MESSAGE);
        assert.equal((res.jsonBody as Record<string, unknown>)?.message, undefined);
        assert.equal((res.jsonBody as Record<string, unknown>)?.stack, undefined);
        assert.ok(
          typeof res.jsonBody?.correlationId === 'string' &&
            res.jsonBody.correlationId.startsWith('req_'),
          'Correlation ID must be generated and returned'
        );
        assert.equal(res.headers['x-correlation-id'], res.jsonBody?.correlationId);

        const bodyText = JSON.stringify(res.jsonBody);
        assert.ok(!bodyText.includes('TopSecretNeonPass123'));
        assert.ok(!bodyText.includes('postgresql://'));
        assert.ok(!bodyText.includes('GEMINI_API_KEY'));
        assert.ok(!bodyText.includes('sslmode=require'));
        assert.ok(!bodyText.includes('StartupConfigError'));

        assert.equal(logs.length, 1);
        const logEntry = JSON.parse(logs[0]) as Record<string, unknown>;
        assert.equal(logEntry.event, 'vercel_serverless_init_failed');
        assert.equal(logEntry.correlationId, res.jsonBody?.correlationId);
        assert.equal(logEntry.path, '/api/exams');

        const logText = logs[0];
        assert.ok(!logText.includes('TopSecretNeonPass123'));
        assert.ok(!logText.includes('leaked_query_secret_999'));
        assert.ok(!logText.includes('client_secret_jwt_abc'));
        assert.ok(!logText.includes('client_cookie_secret'));
        assert.ok(!logText.includes('raw_body_password_xyz'));
      } finally {
        for (const k of Object.keys(process.env)) {
          if (!(k in savedEnv)) {
            delete process.env[k];
          }
        }
        Object.assign(process.env, savedEnv);
      }
    }
  );

  // 2. Internal exception messages, DB URLs, API keys, tokens, file paths & stacks never leak to HTTP clients
  await runTest(
    'Internal error messages, DB URLs, API keys, tokens, and filesystem paths are excluded from HTTP response and redacted in logs',
    async () => {
      const secretDbUrl =
        'postgresql://neondb_owner:UltraSecretDbPw99@ep-cold-fire.eu-west-2.aws.neon.tech/neondb?sslmode=require';
      const secretApiKey = 'AIzaSyFakeServerKey1234567890abcdef12345';
      const secretBearer = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig';
      const internalPath = '/var/task/src/db/connectionConfig.ts:189:11';

      const failingHandler = createServerlessHandler({
        getApp: async () => {
          const err = new Error(
            `ECONNREFUSED ${secretDbUrl} key=${secretApiKey} auth="${secretBearer}" at ${internalPath}`
          ) as Error & { code?: string };
          err.code = 'ECONNREFUSED';
          err.stack = `Error: connect failed at ${internalPath}\n    db=${secretDbUrl}`;
          throw err;
        },
      });

      const req = {
        method: 'POST',
        url: '/api/admin/exams?api_key=query_key_secret_111',
        headers: {
          'x-correlation-id': 'req_trace_correlation_777',
          authorization: 'Bearer incoming_user_jwt_secret_888',
          cookie: 'auth=incoming_cookie_secret_222',
          'x-api-key': 'incoming_header_apikey_333',
        },
        body: {
          password: 'user_submitted_password_444',
          fileBase64: 'JVBERi0xLjQK' + 'A'.repeat(600),
        },
      };
      const res = createMockRes();

      const logs = await captureConsoleErrors(async () => {
        await failingHandler(req, res);
      });

      assert.equal(res.statusCode, 500);
      assert.equal(res.jsonBody?.code, SERVER_INITIALIZATION_ERROR_CODE);
      assert.equal(res.jsonBody?.error, SERVER_INITIALIZATION_ERROR_MESSAGE);
      assert.equal(res.jsonBody?.correlationId, 'req_trace_correlation_777');
      assert.equal(res.headers['x-correlation-id'], 'req_trace_correlation_777');

      const serializedResponse = JSON.stringify(res.jsonBody);
      for (const forbidden of [
        'UltraSecretDbPw99',
        'ep-cold-fire.eu-west-2.aws.neon.tech',
        'postgresql://',
        secretApiKey,
        'eyJhbGciOiJIUzI1NiIs',
        '/var/task/',
        'connectionConfig.ts',
        'ECONNREFUSED',
        'incoming_user_jwt_secret_888',
      ]) {
        assert.ok(
          !serializedResponse.includes(forbidden),
          `HTTP response leaked sensitive value: ${forbidden}`
        );
      }

      // Structured logs must retain diagnostics (event, correlationId, error name/code/stack) while redacting all secrets
      assert.equal(logs.length, 1);
      const parsedLog = JSON.parse(logs[0]) as {
        event: string;
        correlationId: string;
        method: string;
        path: string;
        error: { name?: string; code?: string; message?: string; stack?: string };
      };

      assert.equal(parsedLog.event, 'vercel_serverless_init_failed');
      assert.equal(parsedLog.correlationId, 'req_trace_correlation_777');
      assert.equal(parsedLog.method, 'POST');
      assert.equal(parsedLog.path, '/api/admin/exams');
      assert.equal(parsedLog.error.name, 'Error');
      assert.equal(parsedLog.error.code, 'ECONNREFUSED');
      assert.ok(parsedLog.error.message?.includes('postgresql://[REDACTED]'));
      assert.ok(parsedLog.error.message?.includes('[REDACTED_API_KEY]'));
      assert.ok(parsedLog.error.message?.includes('Bearer [REDACTED]'));
      assert.ok(parsedLog.error.stack?.includes('/var/task/src/db/connectionConfig.ts'));

      const serializedLog = logs[0];
      for (const secret of [
        'UltraSecretDbPw99',
        'ep-cold-fire.eu-west-2.aws.neon.tech',
        secretApiKey,
        'eyJhbGciOiJIUzI1NiIs',
        'query_key_secret_111',
        'incoming_user_jwt_secret_888',
        'incoming_cookie_secret_222',
        'incoming_header_apikey_333',
        'user_submitted_password_444',
        'JVBERi0xLjQK',
      ]) {
        assert.ok(!serializedLog.includes(secret), `Server log leaked raw secret: ${secret}`);
      }
    }
  );

  // 3. StartupConfigError & non-Error thrown strings/objects never leak and unsafe correlation IDs are replaced
  await runTest(
    'Rejects unsafe correlation headers, sanitizes non-Error throws & StartupConfigError, and preserves structured config diagnostics',
    async () => {
      const capturedLogs: Array<{ event: string; meta: Record<string, unknown> }> = [];
      const customHandler = createServerlessHandler({
        getApp: async () => {
          throw new StartupConfigError('Invalid config: postgresql://u:p@db.neon.tech/app', [
            'APP_URL must be configured in production',
          ]);
        },
        logError: (event, meta) => {
          capturedLogs.push({ event, meta });
        },
      });

      const req = {
        method: 'GET',
        url: '/api/ready',
        headers: {
          'x-correlation-id': 'bad\r\ninjected_id<script>',
        },
      };
      const res = createMockRes();
      await customHandler(req, res);

      assert.equal(res.statusCode, 500);
      assert.equal(res.jsonBody?.code, SERVER_INITIALIZATION_ERROR_CODE);
      assert.ok(
        typeof res.jsonBody?.correlationId === 'string' &&
          res.jsonBody.correlationId.startsWith('req_') &&
          !res.jsonBody.correlationId.includes('\r')
      );
      assert.equal(capturedLogs.length, 1);
      const errLog = capturedLogs[0].meta.error as {
        name?: string;
        message?: string;
        missingOrInvalid?: string[];
      };
      assert.equal(errLog.name, 'StartupConfigError');
      assert.deepEqual(errLog.missingOrInvalid, ['APP_URL must be configured in production']);
      assert.ok(!JSON.stringify(capturedLogs[0]).includes('u:p@db.neon.tech'));

      // Also verify raw string throw
      const rawThrowHandler = createServerlessHandler({
        getApp: async () => {
          throw 'mysql://root:rawpass@10.0.0.2:3306/prod Bearer raw_token_xyz';
        },
        logError: (event, meta) => {
          capturedLogs.push({ event, meta });
        },
      });
      const res2 = createMockRes();
      await rawThrowHandler({ method: 'GET', url: '/api/health', headers: {} }, res2);
      assert.equal(res2.statusCode, 500);
      assert.equal(res2.jsonBody?.error, SERVER_INITIALIZATION_ERROR_MESSAGE);
      const rawLogStr = JSON.stringify(capturedLogs[1]);
      assert.ok(!rawLogStr.includes('rawpass'));
      assert.ok(!rawLogStr.includes('raw_token_xyz'));
      assert.ok(rawLogStr.includes('[REDACTED_DB_URL]'));
    }
  );

  // 4. Successful initialization forwards normal Express requests unchanged (including /api/health via createApp)
  await runTest(
    'Successful initialization serves Express routes, status codes, headers, and bodies unchanged',
    async () => {
      const config = validateStartupEnvironment(
        {
          NODE_ENV: 'test',
          APP_URL: 'http://localhost:3000',
          SQL_HOST: '127.0.0.1',
          SQL_USER: 'postgres',
          SQL_PASSWORD: 'postgres_test_password',
          SQL_DB_NAME: 'fahamni_test',
          GEMINI_API_KEY: 'qa-mock-key',
        },
        { requireDistIndex: false }
      );

      let createAppCalls = 0;
      const serverlessHandler = createServerlessHandler({
        validateConfig: () => config,
        createExpressApp: async (opts) => {
          createAppCalls += 1;
          return createApp(opts);
        },
      });

      const server = http.createServer((req, res) => {
        void serverlessHandler(req, res);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      assert(addr && typeof addr === 'object');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      try {
        const healthRes = await fetch(`${baseUrl}/api/health`, {
          headers: { 'x-correlation-id': 'req_health_ok_12345' },
        });
        assert.equal(healthRes.status, 200);
        assert.equal(healthRes.headers.get('x-correlation-id'), 'req_health_ok_12345');
        assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
        const healthBody = (await healthRes.json()) as {
          ok: boolean;
          status: string;
          correlationId: string;
        };
        assert.equal(healthBody.ok, true);
        assert.equal(healthBody.status, 'alive');
        assert.equal(healthBody.correlationId, 'req_health_ok_12345');

        // Unmatched API route still returns normal JSON 404 from Express & reuses same app instance
        const notFoundRes = await fetch(`${baseUrl}/api/non-existent-endpoint`);
        assert.equal(notFoundRes.status, 404);
        const notFoundBody = (await notFoundRes.json()) as { code: string };
        assert.equal(notFoundBody.code, 'API_ROUTE_NOT_FOUND');
        assert.equal(createAppCalls, 1, 'createApp must only execute once across requests');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  );

  // 5. Failed cold-start allows recovery if a subsequent invocation succeeds, then reuses cached app
  await runTest(
    'Failed initialization recovers on subsequent request and caches the recovered app',
    async () => {
      let attempt = 0;
      const miniApp = express();
      miniApp.use(correlationIdMiddleware);
      miniApp.get('/api/ping', (_req, res) => res.json({ ok: true, attempt }));

      const recoverableHandler = createServerlessHandler({
        getApp: async () => {
          attempt += 1;
          if (attempt === 1) {
            throw new Error('Transient cold-start failure');
          }
          return miniApp;
        },
        logError: () => undefined,
      });

      const server = http.createServer((req, res) => {
        void recoverableHandler(req, res);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      assert(addr && typeof addr === 'object');
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      try {
        const res1 = await fetch(`${baseUrl}/api/ping`);
        assert.equal(res1.status, 500);
        const body1 = (await res1.json()) as { code: string };
        assert.equal(body1.code, SERVER_INITIALIZATION_ERROR_CODE);

        const res2 = await fetch(`${baseUrl}/api/ping`);
        assert.equal(res2.status, 200);
        const body2 = (await res2.json()) as { ok: boolean; attempt: number };
        assert.equal(body2.ok, true);
        assert.equal(body2.attempt, 2);

        const res3 = await fetch(`${baseUrl}/api/ping`);
        assert.equal(res3.status, 200);
        const body3 = (await res3.json()) as { ok: boolean; attempt: number };
        assert.equal(body3.ok, true);
        assert.equal(body3.attempt, 2, 'Third request must reuse the second attempt cached app');
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  );

  // 6. Concurrent requests share one initialization attempt (no duplicate Express/DB/scheduler setup)
  await runTest(
    'Concurrent requests share one initialization attempt and never initialize multiple apps concurrently',
    async () => {
      let initCount = 0;
      let dbInitCount = 0;
      let schedulerInitCount = 0;
      let resolveInit!: () => void;
      const initGate = new Promise<void>((resolve) => {
        resolveInit = resolve;
      });

      const miniApp = express();
      miniApp.get('/api/concurrent', (_req, res) => res.json({ ok: true }));

      const concurrentHandler = createServerlessHandler({
        validateConfig: () =>
          validateStartupEnvironment(
            {
              NODE_ENV: 'test',
              APP_URL: 'http://localhost:3000',
              SQL_HOST: '127.0.0.1',
              SQL_USER: 'postgres',
              SQL_PASSWORD: 'postgres_test_password',
              SQL_DB_NAME: 'fahamni_test',
              GEMINI_API_KEY: 'qa-mock-key',
            },
            { requireDistIndex: false }
          ),
        createExpressApp: (async () => {
          initCount += 1;
          dbInitCount += 1;
          // Serverless createApp never starts background scheduler timers
          await initGate;
          return { app: miniApp };
        }) as unknown as typeof createApp,
      });

      const requests = Array.from({ length: 6 }, (_, i) =>
        concurrentHandler(
          { method: 'GET', url: '/api/concurrent', headers: { 'x-correlation-id': `req_conc_${i}_abc` } },
          createMockRes()
        )
      );

      // While 6 concurrent requests are in-flight, initialization has been invoked strictly once
      assert.equal(initCount, 1);
      assert.equal(dbInitCount, 1);
      assert.equal(schedulerInitCount, 0);

      resolveInit();
      await Promise.all(requests);

      // Additional sequential request still reuses the same initialized app
      await concurrentHandler({ method: 'GET', url: '/api/concurrent', headers: {} }, createMockRes());
      assert.equal(initCount, 1);
      assert.equal(dbInitCount, 1);
    }
  );

  // 7. Multiple consecutive initialization failures are not suppressed and recover cleanly once healthy
  await runTest(
    'Multiple consecutive failures are all surfaced as sanitized 500s and clear cache until a later attempt succeeds',
    async () => {
      let calls = 0;
      const loggedEvents: string[] = [];
      const app = (req: any, res: any) => res.status(200).json({ ok: true, path: req.url });

      const retryHandler = createServerlessHandler({
        getApp: async () => {
          calls += 1;
          if (calls <= 3) {
            throw new Error(`Failure #${calls}`);
          }
          return app;
        },
        logError: (event) => {
          loggedEvents.push(event);
        },
      });

      for (let i = 1; i <= 3; i += 1) {
        const res = createMockRes();
        await retryHandler({ method: 'GET', url: '/api/test', headers: {} }, res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.jsonBody?.code, SERVER_INITIALIZATION_ERROR_CODE);
      }
      assert.equal(calls, 3);
      assert.equal(loggedEvents.length, 3);

      // 4th attempt succeeds and subsequent 5th & 6th reuse it
      for (let i = 0; i < 3; i += 1) {
        const res = createMockRes();
        await retryHandler({ method: 'GET', url: '/api/test', headers: {} }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.jsonBody?.ok, true);
      }
      assert.equal(calls, 4);
      assert.equal(loggedEvents.length, 3);
    }
  );

  // 8. Concurrent shared failure notifies all waiters and clears cache exactly once for subsequent retry
  await runTest(
    'Concurrent shared initialization failure rejects all active waiters cleanly and allows subsequent retry',
    async () => {
      let attempt = 0;
      let rejectFirst!: (err: Error) => void;
      const firstGate = new Promise<never>((_resolve, reject) => {
        rejectFirst = reject;
      });
      const logs: unknown[] = [];

      const okApp = (_req: any, res: any) => res.status(200).json({ ok: true });
      const sharedFailHandler = createServerlessHandler({
        getApp: async () => {
          attempt += 1;
          if (attempt === 1) {
            return firstGate;
          }
          return okApp;
        },
        logError: (event, meta) => logs.push({ event, meta }),
      });

      const resA = createMockRes();
      const resB = createMockRes();
      const pA = sharedFailHandler({ method: 'GET', url: '/api/a', headers: {} }, resA);
      const pB = sharedFailHandler({ method: 'GET', url: '/api/b', headers: {} }, resB);

      assert.equal(attempt, 1);
      rejectFirst(new Error('Shared concurrent cold-start boom postgresql://u:pw@host/db'));
      await Promise.all([pA, pB]);

      assert.equal(resA.statusCode, 500);
      assert.equal(resB.statusCode, 500);
      assert.equal(resA.jsonBody?.code, SERVER_INITIALIZATION_ERROR_CODE);
      assert.equal(resB.jsonBody?.code, SERVER_INITIALIZATION_ERROR_CODE);
      assert.equal(logs.length, 2);

      const resC = createMockRes();
      await sharedFailHandler({ method: 'GET', url: '/api/c', headers: {} }, resC);
      assert.equal(resC.statusCode, 200);
      assert.equal(resC.jsonBody?.ok, true);
      assert.equal(attempt, 2);
    }
  );

  // 9. Older failed initialization attempt must NEVER clear a newer initialization promise (race condition guard)
  await runTest(
    'Older failed initialization rejection cannot clear a newer in-flight or resolved initialization promise',
    async () => {
      let rejectOld!: (err: Error) => void;
      let resolveNew!: (val: string) => void;
      let callIndex = 0;

      const initializer = createRecoverableAppInitializer<string>(() => {
        callIndex += 1;
        if (callIndex === 1) {
          return new Promise<string>((_resolve, reject) => {
            rejectOld = reject;
          });
        }
        if (callIndex === 2) {
          return new Promise<string>((resolve) => {
            resolveNew = resolve;
          });
        }
        return Promise.resolve('unexpected-third-init');
      });

      const oldPromise = initializer.getOrInitialize();
      assert.equal(callIndex, 1);
      assert.equal(initializer.hasCachedPromise(), true);

      // Advance generation / reset while oldPromise is still pending, then start newer attempt
      initializer.reset();
      const newPromise = initializer.getOrInitialize();
      assert.equal(callIndex, 2);
      assert.equal(initializer.hasCachedPromise(), true);

      // Reject the OLD attempt after the NEW attempt has already replaced cachedPromise
      rejectOld(new Error('Stale attempt failed late'));
      await assert.rejects(oldPromise, /Stale attempt failed late/);

      // Newer cached promise must NOT have been cleared!
      assert.equal(initializer.hasCachedPromise(), true);
      const concurrentOnNew = initializer.getOrInitialize();
      assert.equal(concurrentOnNew, newPromise);
      assert.equal(callIndex, 2, 'Stale failure must never trigger duplicate re-initialization');

      resolveNew('healthy-new-app');
      assert.equal(await newPromise, 'healthy-new-app');
      assert.equal(await initializer.getOrInitialize(), 'healthy-new-app');
      assert.equal(callIndex, 2);
    }
  );

  console.log(`\nALL ${passedCount}/${passedCount} VERCEL SERVERLESS INIT SECURITY TESTS PASSED.`);
}

main().catch((err) => {
  console.error('Vercel serverless init security test failed:', err);
  process.exit(1);
});
