import 'dotenv/config';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { and, eq } from 'drizzle-orm';
import {
  formatStartupConfigSummary,
  StartupConfigError,
  validateStartupEnvironment,
} from '../src/lib/envConfig.ts';
import {
  correlationIdMiddleware,
  getCorrelationId,
  logger,
  redactSensitiveText,
  redactSensitiveValue,
} from '../src/lib/logger.ts';
import {
  createCorsOriginMiddleware,
  createGlobalErrorHandler,
  createInFlightRequestTracker,
  createSecurityHeadersMiddleware,
  isOriginAllowed,
  registerHealthAndReadinessRoutes,
  registerUnmatchedApiAndProductionStaticRoutes,
} from '../src/middleware/httpSecurity.ts';
import {
  checkDatabaseReadiness,
  closeDatabasePool,
  db,
  getDatabasePoolStats,
  isDatabaseTransientOrExhaustionError,
} from '../src/db/index.ts';
import {
  notifications,
  profiles,
  schedulerLeases,
  studentProfiles,
} from '../src/db/schema.ts';
import { IdentityError } from '../src/db/users.ts';
import { handleApiRouteError } from '../src/routes/routeErrorHandler.ts';
import {
  abortAllActiveSchedulerJobs,
  finalizeDistributedLease,
  isSchedulerJobInProcessBusy,
  renewDistributedLease,
  runWithDistributedSchedulerLock,
  SchedulerJobTimeoutError,
  SchedulerLeaseLostError,
  SchedulerLeaseUncertainError,
  SchedulerShutdownError,
  tryAcquireDistributedLease,
  verifyDistributedLeaseOwnership,
  waitForActiveSchedulerJobs,
} from '../src/services/schedulerService.ts';
import { evaluateAndTriggerPeakStudyReminder } from '../src/services/peakStudyReminderService.ts';
import {
  closeAllDailyGoalStreams,
  getActiveDailyGoalStreamCount,
  registerDailyGoalStream,
} from '../src/services/studyGoalService.ts';
import { scanDistDirectoryForSecrets } from '../scripts/verify-bundle-secrets.ts';
import {
  DOCUMENTED_AUDIT_EXCEPTIONS,
  evaluateDependencyAuditReport,
  normalizeNpmAuditJson,
  parseNpmAuditOutput,
  runLiveAuditJson,
  runLiveBunAuditJson,
  verifyLockfileIntegrity,
} from '../scripts/audit-dependencies.ts';

let passed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passed += 1;
  process.stdout.write('OK\n');
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function listenEphemeral(app: express.Express): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected numeric server address'));
        return;
      }
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
    server.on('error', reject);
  });
}

async function closeHttpServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function makeValidProdEnv(distIndexPath: string): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    PORT: '3000',
    APP_URL: 'https://fahamni.edu.dz',
    GEMINI_API_KEY: 'AIzaSyTestFakeProductionServerKeyValue999',
    SQL_HOST: '10.0.0.5',
    SQL_USER: 'fahamni_app',
    SQL_PASSWORD: 'super-strong-prod-password',
    SQL_DB_NAME: 'fahamni',
    SQL_SSL: 'require',
    CORS_ALLOWED_ORIGINS: 'https://aistudio.google.com',
  };
}

async function main() {
  console.log('\nTASK 10 — FAHAMNI Production Infrastructure & Security Tests');

  const tmpRoot = makeTempDir('fahamni-infra-test-');
  const fakeDistDir = path.join(tmpRoot, 'dist');
  const fakeAssetsDir = path.join(fakeDistDir, 'assets');
  fs.mkdirSync(fakeAssetsDir, { recursive: true });
  const fakeDistIndex = path.join(fakeDistDir, 'index.html');
  fs.writeFileSync(fakeDistIndex, '<!doctype html><html><body>FAHAMNI_APP</body></html>', 'utf8');
  fs.writeFileSync(path.join(fakeAssetsDir, 'app-abc123.js'), 'console.log("fahamni");', 'utf8');

  try {
    await runTest('1. Env validation fails fast in production on missing/placeholder secrets and bad config', () => {
      assert.throws(
        () =>
          validateStartupEnvironment(
            {
              NODE_ENV: 'production',
              APP_URL: 'http://insecure.example.com',
              GEMINI_API_KEY: 'MY_GEMINI_API_KEY',
              SQL_HOST: '',
              SQL_USER: 'u',
              SQL_PASSWORD: '',
              SQL_DB_NAME: 'db',
              CORS_ALLOWED_ORIGINS: '*',
              CHARGILY_API_KEY: 'only_key_without_secret',
              ADMIN_BOOTSTRAP_TOKEN: 'short',
            },
            { requireDistIndex: true, distIndexPath: path.join(tmpRoot, 'missing.html') }
          ),
        (err: unknown) => {
          assert(err instanceof StartupConfigError);
          assert(err.missingOrInvalid.some((m) => m.includes('GEMINI_API_KEY')));
          assert(err.missingOrInvalid.some((m) => m.includes('https://')));
          assert(err.missingOrInvalid.some((m) => m.includes('SQL_HOST')));
          assert(err.missingOrInvalid.some((m) => m.includes('SQL_PASSWORD')));
          assert(err.missingOrInvalid.some((m) => m.includes('wildcard "*"')));
          assert(err.missingOrInvalid.some((m) => m.includes('CHARGILY')));
          assert(err.missingOrInvalid.some((m) => m.includes('ADMIN_BOOTSTRAP_TOKEN')));
          assert(err.missingOrInvalid.some((m) => m.includes('Built frontend bundle missing')));
          return true;
        }
      );

      // Additional production fail-fast validations: test password, allow empty password, TCP SSL, placeholders
      assert.throws(
        () =>
          validateStartupEnvironment({
            ...makeValidProdEnv(fakeDistIndex),
            SQL_PASSWORD: 'postgres_test_password',
          }),
        (err: unknown) =>
          err instanceof StartupConfigError &&
          err.missingOrInvalid.some((m) => m.includes('Default test password'))
      );

      assert.throws(
        () =>
          validateStartupEnvironment({
            ...makeValidProdEnv(fakeDistIndex),
            ALLOW_EMPTY_SQL_PASSWORD: 'true',
          }),
        (err: unknown) =>
          err instanceof StartupConfigError &&
          err.missingOrInvalid.some((m) => m.includes('ALLOW_EMPTY_SQL_PASSWORD=true is strictly prohibited'))
      );

      assert.throws(
        () =>
          validateStartupEnvironment({
            ...makeValidProdEnv(fakeDistIndex),
            SQL_SSL: 'disable',
          }),
        (err: unknown) =>
          err instanceof StartupConfigError &&
          err.missingOrInvalid.some((m) => m.includes('SQL_SSL=require is strictly required'))
      );

      // Unix socket connection allows SQL_SSL=disable in production
      const unixSocketConfig = validateStartupEnvironment({
        ...makeValidProdEnv(fakeDistIndex),
        SQL_HOST: '/cloudsql/fahamni-project:us-central1:fahamni-db',
        SQL_SSL: 'disable',
      });
      assert.equal(unixSocketConfig.isProduction, true);
      assert.equal(unixSocketConfig.sqlSslMode, 'disable');

      const valid = validateStartupEnvironment(makeValidProdEnv(fakeDistIndex), {
        requireDistIndex: true,
        distIndexPath: fakeDistIndex,
      });
      assert.equal(valid.isProduction, true);
      assert.equal(valid.appOrigin, 'https://fahamni.edu.dz');

      // Verify formatStartupConfigSummary contains no secrets and displays boolean states
      const summary = formatStartupConfigSummary(valid);
      assert(summary.includes('Production Profile:      true'));
      assert(summary.includes('PostgreSQL Configured:   true'));
      assert(!summary.includes('super-strong-prod-password'), 'Summary must never print SQL_PASSWORD');
      assert(!summary.includes('AIzaSyTestFakeProductionServerKeyValue999'), 'Summary must never print GEMINI_API_KEY');
      assert(valid.allowedCorsOrigins.includes('https://fahamni.edu.dz'));
      assert(valid.allowedCorsOrigins.includes('https://aistudio.google.com'));

      const devWithProxyPort = validateStartupEnvironment({
        NODE_ENV: 'development',
        PORT: '8080',
        CORS_ALLOWED_ORIGINS: '*',
        SQL_HOST: '10.0.0.5',
        SQL_USER: 'fahamni_app',
        SQL_PASSWORD: 'dev-password',
        SQL_DB_NAME: 'fahamni',
      });
      assert.equal(devWithProxyPort.port, 3000);
      assert.equal(devWithProxyPort.allowedCorsOrigins.includes('*'), false);

      const prodWithPort8080 = validateStartupEnvironment(
        {
          ...makeValidProdEnv(fakeDistIndex),
          PORT: '8080',
        },
        {
          requireDistIndex: true,
          distIndexPath: fakeDistIndex,
        }
      );
      assert.equal(prodWithPort8080.port, 8080);
    });

    await runTest('2. Bundle secret scanner verifies clean dist/ and rejects leaked secrets/URIs', () => {
      const realDist = path.resolve(process.cwd(), 'dist');
      if (fs.existsSync(realDist)) {
        const realScan = scanDistDirectoryForSecrets(realDist);
        assert.equal(
          realScan.ok,
          true,
          `Real dist/ must contain zero server secrets: ${JSON.stringify(realScan.violations)}`
        );
      }

      const cleanScan = scanDistDirectoryForSecrets(fakeDistDir, {
        env: { GEMINI_API_KEY: 'SecretServerKey123456' },
      });
      assert.equal(cleanScan.ok, true);

      const dirtyDir = path.join(tmpRoot, 'dirty-dist');
      fs.mkdirSync(dirtyDir, { recursive: true });
      fs.writeFileSync(
        path.join(dirtyDir, 'leak.js'),
        'const uri = "postgresql://admin:pass@10.0.0.1/fahamni"; const s = "SecretServerKey123456";',
        'utf8'
      );
      const dirtyScan = scanDistDirectoryForSecrets(dirtyDir, {
        env: { GEMINI_API_KEY: 'SecretServerKey123456' },
      });
      assert.equal(dirtyScan.ok, false);
      assert(dirtyScan.violations.length >= 2);
    });

    await runTest('3. Structured logging, correlation ID sanitization & secret redaction', () => {
      const redactedText = redactSensitiveText(
        'Failed Bearer eyJhbGciOi.secretToken connecting postgresql://user:pw@host/db key=AIzaSySecretKey1234567890123456'
      );
      assert(!redactedText.includes('eyJhbGciOi'));
      assert(!redactedText.includes('pw@host'));
      assert(!redactedText.includes('AIzaSySecretKey'));
      assert(redactedText.includes('[REDACTED]'));

      const redactedObj = redactSensitiveValue({
        authorization: 'Bearer secret-jwt',
        sql_password: 'db-password',
        fileBase64: 'A'.repeat(600),
        payload: 'A'.repeat(600),
        nested: new Error('postgresql://dbuser:secretpw@localhost:5432/fahamni'),
      }) as Record<string, unknown>;
      assert.equal(redactedObj.authorization, '[REDACTED]');
      assert.equal(redactedObj.sql_password, '[REDACTED]');
      assert.equal(redactedObj.fileBase64, '[REDACTED]');
      assert(String(redactedObj.payload).includes('REDACTED_BASE64'));
      assert(!JSON.stringify(redactedObj).includes('secretpw'));

      // Verify structured JSON emission preserves correlationId via AsyncLocalStorage
      const capturedLogs: string[] = [];
      const origLog = console.log;
      console.log = (msg?: unknown) => {
        capturedLogs.push(String(msg ?? ''));
      };
      try {
        logger.info('test_structured_event', { authorization: 'Bearer abc', safeField: 42 });
      } finally {
        console.log = origLog;
      }
      assert.equal(capturedLogs.length, 1);
      const parsed = JSON.parse(capturedLogs[0]) as Record<string, unknown>;
      assert.equal(parsed.event, 'test_structured_event');
      assert.equal(parsed.authorization, '[REDACTED]');
      assert.equal(parsed.safeField, 42);
    });

    await runTest('4. HTTP security headers, CORS allowlist/denial, correlation IDs, probes, static/SPA fallback & DB 503 handler', async () => {
      const prodConfig = validateStartupEnvironment(makeValidProdEnv(fakeDistIndex), {
        requireDistIndex: true,
        distIndexPath: fakeDistIndex,
      });

      let shuttingDown = false;
      let forceDbFailure = false;

      const app = express();
      app.disable('x-powered-by');
      app.use(correlationIdMiddleware);
      app.use(createSecurityHeadersMiddleware(prodConfig));
      app.use(createCorsOriginMiddleware(prodConfig));

      registerHealthAndReadinessRoutes(app, {
        config: prodConfig,
        isShuttingDown: () => shuttingDown,
        checkDbReadiness: async (timeoutMs) =>
          forceDbFailure
            ? {
                ok: false,
                latencyMs: 5,
                pool: getDatabasePoolStats(),
                reason: 'DATABASE_UNAVAILABLE_OR_EXHAUSTED',
              }
            : checkDatabaseReadiness(timeoutMs),
      });

      app.get('/api/ping-context', (_req, res) => {
        res.json({ ok: true, correlationId: getCorrelationId() });
      });

      app.get('/api/simulate-db-exhaustion', (_req, _res, next) => {
        const err = Object.assign(new Error('timeout exceeded when trying to connect'), {
          code: '53300',
        });
        next(err);
      });

      app.get('/api/simulate-crash', (_req, _res, next) => {
        next(new Error('Unexpected failure postgresql://app:supersecret@10.0.0.9/db'));
      });

      registerUnmatchedApiAndProductionStaticRoutes(app, fakeDistDir);
      app.use(createGlobalErrorHandler());

      const { server, baseUrl } = await listenEphemeral(app);
      try {
        // Security headers & correlation ID propagation
        const pingRes = await fetch(`${baseUrl}/api/ping-context`, {
          headers: {
            'X-Correlation-Id': 'corr-test-12345678',
            Origin: 'https://fahamni.edu.dz',
          },
        });
        assert.equal(pingRes.status, 200);
        assert.equal(pingRes.headers.get('x-correlation-id'), 'corr-test-12345678');
        assert.equal(pingRes.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(pingRes.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
        assert.equal(pingRes.headers.get('access-control-allow-origin'), 'https://fahamni.edu.dz');
        assert.notEqual(pingRes.headers.get('access-control-allow-origin'), '*');
        assert.equal(pingRes.headers.get('x-powered-by'), null);
        assert(pingRes.headers.get('strict-transport-security')?.includes('max-age=31536000'));
        const pingBody = (await pingRes.json()) as { correlationId: string };
        assert.equal(pingBody.correlationId, 'corr-test-12345678');

        // Malicious correlation ID header rejected & replaced
        const badCorrRes = await fetch(`${baseUrl}/api/ping-context`, {
          headers: { 'X-Correlation-Id': 'bad id;drop <script>' },
        });
        const generatedId = badCorrRes.headers.get('x-correlation-id') || '';
        assert(generatedId.startsWith('req_'));

        // Disallowed cross-origin rejected 403
        const evilOriginRes = await fetch(`${baseUrl}/api/ping-context`, {
          headers: { Origin: 'https://evil-attacker.example' },
        });
        assert.equal(evilOriginRes.status, 403);
        assert.equal(evilOriginRes.headers.get('access-control-allow-origin'), null);

        // Live readiness & liveness probes
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        const readyRes = await fetch(`${baseUrl}/api/ready`);
        assert.equal(readyRes.status, 200);
        const readyJson = (await readyRes.json()) as { ok: boolean; status: string };
        assert.equal(readyJson.ok, true);
        assert.equal(readyJson.status, 'ready');

        // Simulated DB outage -> 503 readiness, liveness stays 200
        forceDbFailure = true;
        assert.equal((await fetch(`${baseUrl}/api/ready`)).status, 503);
        assert.equal((await fetch(`${baseUrl}/api/health`)).status, 200);
        forceDbFailure = false;

        // DB exhaustion middleware -> 503 with Retry-After and zero secret leaks
        const dbErrRes = await fetch(`${baseUrl}/api/simulate-db-exhaustion`);
        assert.equal(dbErrRes.status, 503);
        assert.equal(dbErrRes.headers.get('retry-after'), '5');
        const dbErrJson = (await dbErrRes.json()) as { code: string; correlationId: string };
        assert.equal(dbErrJson.code, 'DATABASE_UNAVAILABLE');
        assert(Boolean(dbErrJson.correlationId));

        // Unhandled error never leaks connection URI or stack
        const crashRes = await fetch(`${baseUrl}/api/simulate-crash`);
        assert.equal(crashRes.status, 500);
        const crashText = await crashRes.text();
        assert(!crashText.includes('supersecret'));
        assert(!crashText.includes('10.0.0.9'));

        // Unmatched /api/* returns JSON 404 (never index.html)
        const api404 = await fetch(`${baseUrl}/api/non-existent-route`);
        assert.equal(api404.status, 404);
        assert(api404.headers.get('content-type')?.includes('application/json'));

        // Missing static file returns 404 (never index.html)
        const missingAsset = await fetch(`${baseUrl}/assets/missing-chunk.js`);
        assert.equal(missingAsset.status, 404);
        const missingFavicon = await fetch(`${baseUrl}/missing-file.json`);
        assert.equal(missingFavicon.status, 404);

        // Existing hashed asset served with immutable caching
        const assetOk = await fetch(`${baseUrl}/assets/app-abc123.js`);
        assert.equal(assetOk.status, 200);
        assert(assetOk.headers.get('cache-control')?.includes('immutable'));

        // SPA client route returns index.html with no-cache, AI Studio frame-ancestors, and no 'unsafe-eval' in production CSP
        const spaOk = await fetch(`${baseUrl}/practice-center`);
        assert.equal(spaOk.status, 200);
        assert(spaOk.headers.get('cache-control')?.includes('no-cache'));
        const prodCsp = spaOk.headers.get('content-security-policy') || '';
        assert(prodCsp.includes('https://aistudio.google.com'));
        assert(
          !prodCsp.includes("'unsafe-eval'"),
          `Production document Content-Security-Policy must not include 'unsafe-eval': ${prodCsp}`
        );

        const scriptSrcMatch = /script-src\s+([^;]+)/i.exec(prodCsp);
        assert.ok(scriptSrcMatch, 'script-src directive must be present');
        assert(
          !scriptSrcMatch[1].includes("'unsafe-inline'"),
          `Production script-src directive must not include 'unsafe-inline': ${scriptSrcMatch[1]}`
        );
        assert(prodCsp.includes('https://*.firebaseapp.com'));
        assert(prodCsp.includes('https://accounts.google.com'));

        const apiOk = await fetch(`${baseUrl}/api/health`);
        const apiCsp = apiOk.headers.get('content-security-policy') || '';
        assert(apiCsp.includes("default-src 'none'"));

        const htmlText = await spaOk.text();
        assert(htmlText.includes('FAHAMNI_APP'));

        // Draining state returns 503 on both liveness and readiness
        shuttingDown = true;
        assert.equal((await fetch(`${baseUrl}/api/health`)).status, 503);
        assert.equal((await fetch(`${baseUrl}/api/ready`)).status, 503);
      } finally {
        await closeHttpServer(server);
      }
    });

    await runTest('5. Database transient/exhaustion error classifier covers pool & PG codes', () => {
      assert.equal(isDatabaseTransientOrExhaustionError({ code: '53300' }), true);
      assert.equal(isDatabaseTransientOrExhaustionError({ code: 'ECONNREFUSED' }), true);
      assert.equal(
        isDatabaseTransientOrExhaustionError(new Error('timeout exceeded when trying to connect')),
        true
      );
      assert.equal(
        isDatabaseTransientOrExhaustionError(new Error('normal validation error')),
        false
      );
      const stats = getDatabasePoolStats();
      assert(stats.maxPoolSize >= 2 && stats.maxPoolSize <= 100);
    });

    await runTest('6. Multi-replica scheduler lease guarantees single execution and expired lease recovery', async () => {
      const testJobName = `test_infra_lease_${Date.now()}`;
      let executions = 0;

      try {
        // 4 replicas race simultaneously
        const outcomes = await Promise.all(
          ['replica-a', 'replica-b', 'replica-c', 'replica-d'].map((instanceId) =>
            runWithDistributedSchedulerLock(
              {
                jobName: testJobName,
                leaseTtlMs: 30_000,
                cooldownMs: 30_000,
                instanceId,
              },
              async () => {
                executions += 1;
                await new Promise((r) => setTimeout(r, 40));
                return instanceId;
              }
            )
          )
        );

        const ran = outcomes.filter((o) => o.executed);
        assert.equal(executions, 1);
        assert.equal(ran.length, 1);

        // Cooldown prevents immediate re-execution by another replica
        const duringCooldown = await runWithDistributedSchedulerLock(
          {
            jobName: testJobName,
            leaseTtlMs: 30_000,
            cooldownMs: 30_000,
            instanceId: 'replica-e',
          },
          async () => {
            executions += 1;
            return 'replica-e';
          }
        );
        assert.equal(duringCooldown.executed, false);
        assert.equal(duringCooldown.skippedReason, 'LEASE_HELD_BY_OTHER_REPLICA');

        // Simulate expired lease/cooldown -> next replica takes over cleanly
        await db
          .update(schedulerLeases)
          .set({ leaseExpiresAt: new Date(Date.now() - 1_000) })
          .where(eq(schedulerLeases.jobName, testJobName));

        const afterExpiry = await runWithDistributedSchedulerLock(
          {
            jobName: testJobName,
            leaseTtlMs: 30_000,
            cooldownMs: 30_000,
            instanceId: 'replica-e',
          },
          async () => {
            executions += 1;
            return 'replica-e';
          }
        );
        assert.equal(afterExpiry.executed, true);
        assert.equal(executions, 2);
      } finally {
        await db.delete(schedulerLeases).where(eq(schedulerLeases.jobName, testJobName));
      }
    });

    await runTest('7. Concurrent peak-study reminder triggers emit at most 1 notification per student per day', async () => {
      const uid = `infra-peak-test-${Date.now()}`;
      try {
        await db.insert(profiles).values({
          uid,
          email: `${uid}@example.test`,
          fullName: 'Infra Test Student',
          role: 'STUDENT',
          preferredLang: 'en',
          isActive: true,
        });
        await db.insert(studentProfiles).values({
          profileUid: uid,
          educationLevel: 'BAC',
          dailyGoalMinutes: 90,
          studyStreakDays: 2,
          onboardingCompleted: true,
        });

        // Default peak window is 18:00 - 20:00 (UTC+1 -> 17:30 UTC == 18:30 local)
        const nowInsidePeak = new Date('2026-11-30T17:30:00.000Z');
        const results = await Promise.all(
          [0, 1, 2, 3].map(() =>
            evaluateAndTriggerPeakStudyReminder(uid, {
              tzOffsetMinutes: 60,
              now: nowInsidePeak,
            })
          )
        );

        const createdCount = results.filter((r) => r.notificationCreated).length;
        assert.equal(createdCount, 1);

        const rows = await db
          .select({ id: notifications.id })
          .from(notifications)
          .where(and(eq(notifications.profileUid, uid), eq(notifications.category, 'STUDY')));
        assert.equal(rows.length, 1);
      } finally {
        await db.delete(notifications).where(eq(notifications.profileUid, uid));
        await db.delete(studentProfiles).where(eq(studentProfiles.profileUid, uid));
        await db.delete(profiles).where(eq(profiles.uid, uid));
      }
    });

    await runTest('8. Graceful SSE stream teardown closes all registered streams and server.ts keeps Vite dev-only', async () => {
      const app = express();
      app.get('/sse-test', (_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream');
        res.flushHeaders();
        registerDailyGoalStream('sse-test-user', res);
      });

      const { server, baseUrl } = await listenEphemeral(app);
      try {
        const controller = new AbortController();
        const streamPromise = fetch(`${baseUrl}/sse-test`, { signal: controller.signal });
        const res = await streamPromise;
        assert.equal(res.status, 200);
        assert(getActiveDailyGoalStreamCount() >= 1);

        const closedCount = closeAllDailyGoalStreams();
        assert(closedCount >= 1);
        assert.equal(getActiveDailyGoalStreamCount(), 0);
        // Drain response body after closeAllDailyGoalStreams ends it cleanly
        await res.text().catch(() => '');
      } finally {
        await closeHttpServer(server);
      }

      const serverSource = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
      assert(!/^\s*import\s+.*from\s+['"]vite['"]/m.test(serverSource));
      assert(serverSource.includes("await import('vite')"));
    });

    await runTest('9. CI/CD supply-chain hardening: SHA-pinned actions, least privilege, dependabot & dependency audit gate', () => {
      const ciPath = path.resolve(process.cwd(), '.github/workflows/ci.yml');
      const ciContent = fs.readFileSync(ciPath, 'utf8');

      // 1. Every GitHub Action `uses:` line must be pinned to a full 40-char commit SHA with a version comment
      const usesMatches = [...ciContent.matchAll(/^\s*uses:\s*(.+)$/gm)];
      assert(usesMatches.length >= 7, 'Expected all GitHub Actions in ci.yml to be inspected');
      for (const match of usesMatches) {
        const line = match[1].trim();
        assert(
          /^[a-z0-9_.-]+\/[a-z0-9_.-]+@[a-f0-9]{40}\s+#\s*v\d+/i.test(line),
          `GitHub Action must be pinned to 40-char SHA with version comment: "${line}"`
        );
      }

      // 2. Least-privilege permissions, credential non-persistence, migration idempotency, and deterministic lockfile install
      assert(/permissions:\s*\n\s*contents:\s*read/m.test(ciContent));
      assert(ciContent.includes('persist-credentials: false'));
      assert(ciContent.includes('bun install --frozen-lockfile'));
      assert(ciContent.includes('npm run audit:deps'));
      assert(ciContent.includes('npm run db:migrate'));
      assert(ciContent.includes('release-authorization.json'));
      assert(!ciContent.includes('pull_request_target'));

      // 3. Dependabot configuration exists and covers both npm and github-actions
      const dependabotPath = path.resolve(process.cwd(), '.github/dependabot.yml');
      assert(fs.existsSync(dependabotPath), '.github/dependabot.yml must exist');
      const dependabotContent = fs.readFileSync(dependabotPath, 'utf8');
      assert(dependabotContent.includes('package-ecosystem: "npm"'));
      assert(dependabotContent.includes('package-ecosystem: "github-actions"'));

      // 4. Lockfile integrity check
      const lockCheck = verifyLockfileIntegrity(process.cwd());
      assert.equal(lockCheck.ok, true, lockCheck.errors.join('; '));

      // 5. Dependency audit policy gate rejects critical, unapproved high, unapproved moderate (when enabled), expired exceptions, and stale exceptions
      const criticalBlocked = evaluateDependencyAuditReport({
        'malicious-pkg': [
          {
            id: 999999,
            url: 'https://github.com/advisories/GHSA-1111-2222-3333',
            title: 'Critical RCE',
            severity: 'critical',
            vulnerable_versions: '<2.0.0',
          },
        ],
      });
      assert.equal(criticalBlocked.ok, false);
      assert.equal(criticalBlocked.blockedAdvisories.length, 1);

      const unapprovedHighBlocked = evaluateDependencyAuditReport({
        'unapproved-pkg': [
          {
            id: 888888,
            url: 'https://github.com/advisories/GHSA-4444-5555-6666',
            title: 'Unapproved High Advisory',
            severity: 'high',
            vulnerable_versions: '<1.5.0',
          },
        ],
      });
      assert.equal(unapprovedHighBlocked.ok, false);
      assert.equal(unapprovedHighBlocked.blockedAdvisories[0]?.disposition, 'BLOCKED_UNAPPROVED');

      const unapprovedModerateBlocked = evaluateDependencyAuditReport(
        {
          'unapproved-mod-pkg': [
            {
              id: 777777,
              url: 'https://github.com/advisories/GHSA-7777-8888-9999',
              title: 'Unapproved Moderate Advisory',
              severity: 'moderate',
              vulnerable_versions: '<1.0.0',
            },
          ],
        },
        { failOnUnapprovedModerate: true }
      );
      assert.equal(unapprovedModerateBlocked.ok, false);
      assert.equal(unapprovedModerateBlocked.blockedAdvisories[0]?.disposition, 'BLOCKED_UNAPPROVED');

      const expiredExceptionBlocked = evaluateDependencyAuditReport(
        {
          '@grpc/grpc-js': [
            {
              id: 1240623,
              url: 'https://github.com/advisories/GHSA-m9gg-hp2v-232j',
              title: 'gRPC auth context issue',
              severity: 'high',
              vulnerable_versions: '<1.13.6',
            },
          ],
        },
        {
          exceptions: DOCUMENTED_AUDIT_EXCEPTIONS,
          now: new Date('2028-01-01T00:00:00.000Z'),
        }
      );
      assert.equal(expiredExceptionBlocked.ok, false);
      assert.equal(
        expiredExceptionBlocked.blockedAdvisories[0]?.disposition,
        'BLOCKED_EXPIRED_EXCEPTION'
      );

      // Every configured exception must have full metadata (riskAssessment, justification, owner, reviewByDate)
      for (const ex of DOCUMENTED_AUDIT_EXCEPTIONS) {
        assert(ex.riskAssessment.trim().length >= 20, `Exception ${ex.ghsaId} missing riskAssessment`);
        assert(ex.justification.trim().length >= 20, `Exception ${ex.ghsaId} missing justification`);
        assert(ex.owner.trim().length > 0, `Exception ${ex.ghsaId} missing owner`);
        assert(/^\d{4}-\d{2}-\d{2}$/.test(ex.reviewByDate), `Exception ${ex.ghsaId} invalid reviewByDate`);
      }

      // 6. Live repository dependency audit passes with zero unapproved high/moderate and ZERO stale exceptions
      const { rawReport, toolUsed } = runLiveAuditJson(process.cwd());
      assert(toolUsed === 'bun' || toolUsed === 'npm');

      const liveEvaluation = evaluateDependencyAuditReport(rawReport, {
        exceptions: DOCUMENTED_AUDIT_EXCEPTIONS,
        now: new Date('2026-12-03T12:00:00.000Z'),
        failOnUnapprovedModerate: true,
        failOnStaleExceptions: true,
      });
      assert.equal(
        liveEvaluation.ok,
        true,
        `Unexpected blocked/stale advisories: blocked=${JSON.stringify(liveEvaluation.blockedAdvisories)}, stale=${JSON.stringify(liveEvaluation.staleExceptions)}`
      );
      assert.equal(
        liveEvaluation.staleExceptions.length,
        0,
        `Stale exceptions must be removed: ${JSON.stringify(liveEvaluation.staleExceptions)}`
      );

      // 7. Npm audit normalization test
      const fakeNpmOutput = {
        auditReportVersion: 2,
        vulnerabilities: {
          'test-pkg': {
            name: 'test-pkg',
            severity: 'high',
            via: [
              {
                source: 999111,
                name: 'test-pkg',
                title: 'Synthetic npm test advisory',
                url: 'https://github.com/advisories/GHSA-m9gg-hp2v-232j',
                severity: 'high',
                range: '<1.13.6',
              },
            ],
          },
        },
      };
      const normalizedNpm = normalizeNpmAuditJson(fakeNpmOutput);
      assert.ok(normalizedNpm['test-pkg']);
      assert.equal(normalizedNpm['test-pkg'][0]?.url, 'https://github.com/advisories/GHSA-m9gg-hp2v-232j');
      assert.equal(normalizedNpm['test-pkg'][0]?.severity, 'high');
      assert.equal(parseNpmAuditOutput(JSON.stringify(fakeNpmOutput))?.['test-pkg']?.[0]?.id, 999111);
    });

    await runTest('10. Scheduler lease heartbeat renewal, ownership loss guard, execution deadline & in-flight request draining', async () => {
      const heartbeatJobName = `test_infra_heartbeat_${Date.now()}`;
      const deadlineJobName = `test_infra_deadline_${Date.now()}`;
      const stolenJobName = `test_infra_stolen_${Date.now()}`;

      try {
        // 10a. Lease heartbeat renewal keeps a longer-running job alive across multiple TTL intervals
        // preventing a second replica from stealing the lease mid-flight
        let secondReplicaAttemptOutcome: { executed: boolean; skippedReason?: string } | null = null;
        const hbOutcome = await runWithDistributedSchedulerLock(
          {
            jobName: heartbeatJobName,
            leaseTtlMs: 600,
            heartbeatIntervalMs: 150,
            cooldownMs: 5_000,
            maxExecutionMs: 5_000,
            instanceId: 'replica-hb-owner',
          },
          async (ctx) => {
            await new Promise((r) => setTimeout(r, 750));
            // At t=750ms (past initial 600ms TTL), heartbeat renewals must keep the lease locked by replica-hb-owner
            secondReplicaAttemptOutcome = await runWithDistributedSchedulerLock(
              {
                jobName: heartbeatJobName,
                leaseTtlMs: 600,
                cooldownMs: 5_000,
                instanceId: 'replica-hb-intruder',
              },
              async () => 'intruder-should-not-run'
            );
            ctx.assertLeaseOwned();
            return ctx.getRenewCount();
          }
        );

        assert.equal(hbOutcome.executed, true);
        assert((hbOutcome.renewCount ?? 0) >= 2, `Expected >=2 heartbeat renewals, got ${hbOutcome.renewCount}`);
        assert.ok(secondReplicaAttemptOutcome);
        assert.equal(
          (secondReplicaAttemptOutcome as { executed: boolean }).executed,
          false,
          'Second replica must not acquire a lease while owner is actively renewing via heartbeat'
        );

        // 10b. Hard execution deadline aborts hung scheduled tasks and records FAILED status
        await assert.rejects(
          () =>
            runWithDistributedSchedulerLock(
              {
                jobName: deadlineJobName,
                leaseTtlMs: 500,
                heartbeatIntervalMs: 150,
                cooldownMs: 5_000,
                maxExecutionMs: 650,
                instanceId: 'replica-hung',
              },
              async () => {
                await new Promise((r) => setTimeout(r, 2_500));
                return 'never-reaches';
              }
            ),
          (err: unknown) => err instanceof SchedulerJobTimeoutError && err.jobName === deadlineJobName
        );

        const [deadlineRow] = await db
          .select()
          .from(schedulerLeases)
          .where(eq(schedulerLeases.jobName, deadlineJobName));
        assert.equal(deadlineRow?.lastStatus, 'FAILED');
        assert(deadlineRow?.lastError?.includes('exceeded execution deadline'));

        // 10c. Ownership verification detects if a lease row was externally reassigned mid-run
        await assert.rejects(
          () =>
            runWithDistributedSchedulerLock(
              {
                jobName: stolenJobName,
                leaseTtlMs: 2_000,
                heartbeatIntervalMs: 120,
                cooldownMs: 5_000,
                instanceId: 'replica-original',
              },
              async (ctx) => {
                // Simulate external takeover of the lease row
                await db
                  .update(schedulerLeases)
                  .set({ lockedBy: 'replica-takeover' })
                  .where(eq(schedulerLeases.jobName, stolenJobName));
                await new Promise((r) => setTimeout(r, 260));
                ctx.assertLeaseOwned();
                return 'should-throw-lease-lost';
              }
            ),
          (err: unknown) => err instanceof SchedulerLeaseLostError
        );

        const schedulerDrained = await waitForActiveSchedulerJobs(1_000);
        assert.equal(schedulerDrained, true);

        // 10d. In-flight HTTP request tracker awaits active requests and rejects new /api/* requests while draining
        let isDraining = false;
        const tracker = createInFlightRequestTracker({ isDraining: () => isDraining });
        const app = express();
        app.use(tracker.middleware);

        let releaseSlowRequest!: () => void;
        const slowRequestEntered = new Promise<void>((resolve) => {
          app.get('/api/slow-operation', async (_req, res) => {
            resolve();
            await new Promise<void>((r) => {
              releaseSlowRequest = r;
            });
            res.json({ ok: true, completedBeforeClose: true });
          });
        });

        const { server, baseUrl } = await listenEphemeral(app);
        try {
          const slowFetchPromise = fetch(`${baseUrl}/api/slow-operation`);
          await slowRequestEntered;
          assert.equal(tracker.getActiveCount(), 1);

          // Enter draining mode: new /api/* requests immediately receive 503 SERVER_DRAINING
          isDraining = true;
          const drainPromise = tracker.waitForDrain(3_000);

          const rejectedDuringDrain = await fetch(`${baseUrl}/api/slow-operation`);
          assert.equal(rejectedDuringDrain.status, 503);
          const rejectedBody = (await rejectedDuringDrain.json()) as { code: string };
          assert.equal(rejectedBody.code, 'SERVER_DRAINING');

          // Complete the in-flight request and verify waitForDrain resolves cleanly
          setTimeout(() => releaseSlowRequest(), 80);
          const [slowRes, drainedOk] = await Promise.all([slowFetchPromise, drainPromise]);
          assert.equal(slowRes.status, 200);
          assert.equal(drainedOk, true);
          assert.equal(tracker.getActiveCount(), 0);
        } finally {
          await closeHttpServer(server);
        }
      } finally {
        await db
          .delete(schedulerLeases)
          .where(eq(schedulerLeases.jobName, heartbeatJobName));
        await db
          .delete(schedulerLeases)
          .where(eq(schedulerLeases.jobName, deadlineJobName));
        await db
          .delete(schedulerLeases)
          .where(eq(schedulerLeases.jobName, stolenJobName));
      }
    });

    await runTest(
      '11. Scheduler lease state machine: heartbeat false, DB errors (OWNERSHIP_UNCERTAIN), short outage recovery & outage > TTL (LOST)',
      async () => {
        const prefix = `test_sched_p2_${Date.now()}`;

        // 11a. Heartbeat returns false -> immediate LOST, signal aborted, irreversible step blocked
        {
          let observedStates: string[] = [];
          let irreversibleRan = false;
          let finalizeCalls = 0;

          await assert.rejects(
            () =>
              runWithDistributedSchedulerLock(
                {
                  jobName: `${prefix}_hb_false`,
                  leaseTtlMs: 300,
                  heartbeatIntervalMs: 30,
                  cooldownMs: 1_000,
                  maxExecutionMs: 2_000,
                  instanceId: 'replica-a',
                  internalHooks: {
                    acquireLease: async () => true,
                    renewLease: async () => false,
                    verifyLease: async () => false,
                    finalizeLease: async () => {
                      finalizeCalls += 1;
                      return true;
                    },
                  },
                },
                async (ctx) => {
                  observedStates.push(ctx.getOwnershipState());
                  await new Promise((r) => setTimeout(r, 80));
                  observedStates.push(ctx.getOwnershipState());
                  await ctx.runIrreversibleStep(async () => {
                    irreversibleRan = true;
                  });
                }
              ),
            (err: unknown) => err instanceof SchedulerLeaseLostError
          );

          assert.equal(observedStates[0], 'OWNED');
          assert.equal(irreversibleRan, false, 'Irreversible step must not run after heartbeat returns false');
          assert.equal(
            finalizeCalls,
            0,
            'Worker that lost ownership must not attempt to finalize/overwrite lease row'
          );
        }

        // 11b. Heartbeat throws DB error -> immediate OWNERSHIP_UNCERTAIN blocks irreversible write;
        //      short outage (< TTL) recovers to OWNED when DB comes back and reaches COMPLETED.
        {
          let dbDown = true;
          let uncertainObserved = false;
          let uncertainBlockedWrite = false;
          let writeRanAfterRecovery = false;
          let hbAttempts = 0;

          let heartbeatFailedOnce!: () => void;
          const waitForFailedHeartbeat = new Promise<void>((r) => {
            heartbeatFailedOnce = r;
          });
          let heartbeatRecovered!: () => void;
          const waitForRecoveredHeartbeat = new Promise<void>((r) => {
            heartbeatRecovered = r;
          });

          const outcome = await runWithDistributedSchedulerLock(
            {
              jobName: `${prefix}_short_outage`,
              leaseTtlMs: 600,
              heartbeatIntervalMs: 30,
              cooldownMs: 1_000,
              maxExecutionMs: 3_000,
              instanceId: 'replica-recover',
              internalHooks: {
                acquireLease: async () => true,
                renewLease: async () => {
                  hbAttempts += 1;
                  if (dbDown) {
                    if (hbAttempts === 1) heartbeatFailedOnce();
                    throw Object.assign(new Error('ECONNREFUSED: PostgreSQL temporarily unreachable'), {
                      code: 'ECONNREFUSED',
                    });
                  }
                  heartbeatRecovered();
                  return true;
                },
                verifyLease: async () => !dbDown,
                finalizeLease: async () => true,
              },
            },
            async (ctx) => {
              await waitForFailedHeartbeat;
              await new Promise((r) => setTimeout(r, 10));
              assert.equal(ctx.getOwnershipState(), 'OWNERSHIP_UNCERTAIN');
              uncertainObserved = true;

              // Attempting an irreversible write during OWNERSHIP_UNCERTAIN must fail closed
              await assert.rejects(
                () =>
                  ctx.runIrreversibleStep(async () => {
                    writeRanAfterRecovery = true;
                  }),
                (err: unknown) => err instanceof SchedulerLeaseUncertainError
              );
              uncertainBlockedWrite = true;

              // DB recovers before TTL expires -> next heartbeat restores OWNED
              dbDown = false;
              await waitForRecoveredHeartbeat;
              await new Promise((r) => setTimeout(r, 10));
              assert.equal(ctx.getOwnershipState(), 'OWNED');

              await ctx.runIrreversibleStep(async () => {
                writeRanAfterRecovery = true;
              });
              return 'recovered-ok';
            }
          );

          assert.equal(uncertainObserved, true);
          assert.equal(uncertainBlockedWrite, true);
          assert.equal(writeRanAfterRecovery, true);
          assert.equal(outcome.executed, true);
          assert.equal(outcome.ownershipState, 'COMPLETED');
          assert.equal(outcome.result, 'recovered-ok');
        }

        // 11c. PostgreSQL unavailable longer than lease TTL -> deterministic LOST + signal abort
        {
          let observedAbortSignal: AbortSignal | null = null;
          let irreversibleBlockedAfterExpiry = false;

          await assert.rejects(
            () =>
              runWithDistributedSchedulerLock(
                {
                  jobName: `${prefix}_long_outage`,
                  leaseTtlMs: 120,
                  heartbeatIntervalMs: 25,
                  cooldownMs: 1_000,
                  maxExecutionMs: 2_000,
                  instanceId: 'replica-outage',
                  internalHooks: {
                    acquireLease: async () => true,
                    renewLease: async () => {
                      throw new Error('PostgreSQL connection timed out');
                    },
                    verifyLease: async () => {
                      throw new Error('PostgreSQL connection timed out');
                    },
                    finalizeLease: async () => true,
                  },
                },
                async (ctx) => {
                  observedAbortSignal = ctx.signal;
                  await new Promise<void>((resolve) => {
                    ctx.signal.addEventListener('abort', () => resolve(), { once: true });
                  });
                  assert.equal(ctx.getOwnershipState(), 'LOST');
                  await assert.rejects(
                    () => ctx.runIrreversibleStep(async () => undefined),
                    (err: unknown) => err instanceof SchedulerLeaseLostError
                  );
                  irreversibleBlockedAfterExpiry = true;
                  ctx.assertLeaseOwned();
                }
              ),
            (err: unknown) => err instanceof SchedulerLeaseLostError
          );

          assert.ok(observedAbortSignal && (observedAbortSignal as AbortSignal).aborted);
          assert.equal(irreversibleBlockedAfterExpiry, true);
        }
      }
    );

    await runTest(
      '12. Real PostgreSQL lease expiry: second replica acquires expired lease & recovered original replica cannot renew or overwrite it',
      async () => {
        const jobName = `test_sched_pg_takeover_${Date.now()}`;
        const t0 = new Date('2026-12-01T12:00:00.000Z');
        const tAfterTtl = new Date(t0.getTime() + 10_000); // > 2000ms TTL

        try {
          // Replica A acquires at t0 with 2s TTL
          const acquiredA = await tryAcquireDistributedLease({
            jobName,
            leaseTtlMs: 2_000,
            instanceId: 'replica-original',
            now: t0,
          });
          assert.equal(acquiredA, true);

          // Simulate DB outage > TTL: at tAfterTtl, Replica A tries to renew BEFORE Replica B even arrives
          // SQL `lease_expires_at > now` MUST reject the expired renewal!
          const lateRenewA = await renewDistributedLease({
            jobName,
            leaseTtlMs: 2_000,
            instanceId: 'replica-original',
            now: tAfterTtl,
          });
          assert.equal(
            lateRenewA,
            false,
            'Recovered replica must NOT be able to renew an already-expired lease'
          );

          const lateVerifyA = await verifyDistributedLeaseOwnership({
            jobName,
            instanceId: 'replica-original',
            now: tAfterTtl,
          });
          assert.equal(lateVerifyA, false);

          // Replica B acquires the expired lease cleanly at tAfterTtl
          const acquiredB = await tryAcquireDistributedLease({
            jobName,
            leaseTtlMs: 5_000,
            instanceId: 'replica-takeover',
            now: tAfterTtl,
          });
          assert.equal(acquiredB, true);

          // Replica A tries to finalize after Replica B took over -> MUST return false & NOT touch Replica B's row!
          const rogueFinalizeA = await finalizeDistributedLease({
            jobName,
            instanceId: 'replica-original',
            cooldownMs: 0,
            status: 'FAILED',
            errorMessage: 'stale worker failure',
            now: tAfterTtl,
          });
          assert.equal(rogueFinalizeA, false);

          const [row] = await db
            .select()
            .from(schedulerLeases)
            .where(eq(schedulerLeases.jobName, jobName));
          assert.equal(row?.lockedBy, 'replica-takeover');
          assert.equal(row?.lastStatus, 'RUNNING');
          assert.equal(row?.lastError, null);
        } finally {
          await db.delete(schedulerLeases).where(eq(schedulerLeases.jobName, jobName));
        }
      }
    );

    await runTest(
      '13. Uncooperative job ignoring AbortSignal is fenced locally & across replicas and blocked from late DB writes',
      async () => {
        const jobName = `test_sched_zombie_${Date.now()}`;
        const unhandledErrors: unknown[] = [];
        const onUnhandled = (reason: unknown) => unhandledErrors.push(reason);
        process.on('unhandledRejection', onUnhandled);

        let releaseZombie!: () => void;
        const zombieGate = new Promise<void>((r) => {
          releaseZombie = r;
        });
        let lateDbWriteAttempted = false;
        let lateDbWriteSucceeded = false;
        let lateWriteBlockedByError = false;

        try {
          await assert.rejects(
            () =>
              runWithDistributedSchedulerLock(
                {
                  jobName,
                  leaseTtlMs: 800,
                  heartbeatIntervalMs: 150,
                  cooldownMs: 3_000,
                  maxExecutionMs: 800,
                  instanceId: 'replica-zombie',
                },
                async (ctx) => {
                  // Intentionally ignore ctx.signal and wait until released AFTER timeout
                  await zombieGate;
                  lateDbWriteAttempted = true;
                  try {
                    await ctx.runIrreversibleStep(async () => {
                      lateDbWriteSucceeded = true;
                    });
                  } catch (err) {
                    if (
                      err instanceof SchedulerJobTimeoutError ||
                      err instanceof SchedulerLeaseLostError
                    ) {
                      lateWriteBlockedByError = true;
                    }
                    throw err;
                  }
                  return 'zombie-done';
                }
              ),
            (err: unknown) => err instanceof SchedulerJobTimeoutError && err.jobName === jobName
          );

          // Immediately after timeout while zombie is STILL running:
          // 1. Local job slot MUST stay fenced (IN_PROCESS_BUSY)
          assert.equal(
            isSchedulerJobInProcessBusy(jobName),
            true,
            'Local job slot must stay fenced while uncooperative zombie task is still running'
          );
          const localOverlap = await runWithDistributedSchedulerLock(
            {
              jobName,
              leaseTtlMs: 800,
              cooldownMs: 3_000,
              instanceId: 'replica-zombie',
            },
            async () => 'should-not-overlap-locally'
          );
          assert.equal(localOverlap.executed, false);
          assert.equal(localOverlap.skippedReason, 'IN_PROCESS_BUSY');

          // 2. A second replica MUST NOT acquire the lease while the failure fence cooldown holds
          const remoteOverlap = await runWithDistributedSchedulerLock(
            {
              jobName: `${jobName}_check_remote`,
              leaseTtlMs: 800,
              cooldownMs: 3_000,
              instanceId: 'replica-second',
              internalHooks: {
                acquireLease: (p) =>
                  tryAcquireDistributedLease({
                    ...p,
                    jobName,
                  }),
              },
            },
            async () => 'should-not-overlap-remotely'
          );
          assert.equal(remoteOverlap.executed, false);
          assert.equal(remoteOverlap.skippedReason, 'LEASE_HELD_BY_OTHER_REPLICA');

          // 3. Now release the zombie and verify its late irreversible write is blocked and produces zero unhandled rejections
          releaseZombie();
          await new Promise((r) => setTimeout(r, 60));

          assert.equal(lateDbWriteAttempted, true);
          assert.equal(lateDbWriteSucceeded, false, 'Timed-out zombie must NOT commit late DB writes');
          assert.equal(lateWriteBlockedByError, true);
          assert.equal(
            isSchedulerJobInProcessBusy(jobName),
            false,
            'Local job slot should release once zombie task actually settles'
          );
          assert.equal(unhandledErrors.length, 0, 'Timed-out zombie must not emit unhandledRejection');
        } finally {
          process.off('unhandledRejection', onUnhandled);
          await db.delete(schedulerLeases).where(eq(schedulerLeases.jobName, jobName));
        }
      }
    );

    await runTest(
      '14. Graceful shutdown cancels active scheduled jobs via AbortSignal & abortAllActiveSchedulerJobs and prevents new starts',
      async () => {
        const jobNameA = `test_sched_shutdown_sig_${Date.now()}`;
        const jobNameB = `test_sched_shutdown_global_${Date.now()}`;

        try {
          // 14a. Already-aborted shutdown signal skips lease acquisition immediately
          const preAborted = new AbortController();
          preAborted.abort('SIGTERM');
          const skipped = await runWithDistributedSchedulerLock(
            {
              jobName: jobNameA,
              leaseTtlMs: 1_000,
              cooldownMs: 1_000,
              signal: preAborted.signal,
            },
            async () => 'never-runs'
          );
          assert.equal(skipped.executed, false);
          assert.equal(skipped.skippedReason, 'SHUTDOWN_IN_PROGRESS');

          // 14b. Mid-execution graceful shutdown via abortAllActiveSchedulerJobs aborts active task cleanly
          let taskEntered!: () => void;
          const waitEntered = new Promise<void>((r) => {
            taskEntered = r;
          });
          let postAbortStepExecuted = false;

          const activeRun = runWithDistributedSchedulerLock(
            {
              jobName: jobNameB,
              leaseTtlMs: 2_000,
              cooldownMs: 1_000,
              maxExecutionMs: 5_000,
              instanceId: 'replica-shutdown',
            },
            async (ctx) => {
              taskEntered();
              await new Promise<void>((resolve) => {
                ctx.signal.addEventListener('abort', () => resolve(), { once: true });
              });
              await ctx.runIrreversibleStep(async () => {
                postAbortStepExecuted = true;
              });
            }
          );

          await waitEntered;
          const abortedCount = abortAllActiveSchedulerJobs('signal:SIGTERM');
          assert(abortedCount >= 1, 'abortAllActiveSchedulerJobs must signal active jobs');

          await assert.rejects(
            () => activeRun,
            (err: unknown) => err instanceof SchedulerShutdownError && err.jobName === jobNameB
          );
          assert.equal(postAbortStepExecuted, false, 'Post-shutdown irreversible step must be blocked');
          assert.equal(await waitForActiveSchedulerJobs(1_000), true);
        } finally {
          await db.delete(schedulerLeases).where(eq(schedulerLeases.jobName, jobNameA));
          await db.delete(schedulerLeases).where(eq(schedulerLeases.jobName, jobNameB));
        }
      }
    );

    await runTest(
      '15. Route error handler (handleApiRouteError) sanitizes unexpected 500 errors, strips secret markers/SQL/paths & preserves correlation IDs',
      async () => {
        const app = express();
        app.use(correlationIdMiddleware);

        app.get('/api/test/db-secret-leak', (req, res) => {
          try {
            const fakeDbErr = Object.assign(
              new Error(
                "SELECT * FROM users WHERE password = 'SECRET_MARKER_SQL_INJECTION_EXPOSED' AND token = 'SECRET_TOKEN_MARKER';"
              ),
              { code: '42P01', table: 'users' }
            );
            throw fakeDbErr;
          } catch (err) {
            return handleApiRouteError(res, req, err, 'Unable to query user profile.');
          }
        });

        app.get('/api/test/fs-path-leak', (req, res) => {
          try {
            throw new Error(
              "ENOENT: no such file or directory, open '/var/data/fahamni/storage/secret_keys_SECRET_MARKER_PATH_EXPOSED.pem'"
            );
          } catch (err) {
            return handleApiRouteError(res, req, err, 'Unable to access document storage.');
          }
        });

        app.get('/api/test/safe-domain-4xx', (req, res) => {
          try {
            throw new IdentityError(400, 'USER_EXISTS', 'Email address is already in use.');
          } catch (err) {
            return handleApiRouteError(res, req, err, 'Fallback message');
          }
        });

        const { server, baseUrl } = await listenEphemeral(app);
        try {
          // 1. Synthetic DB error with secret marker -> 500 with sanitized message & preserved correlation ID
          const dbRes = await fetch(`${baseUrl}/api/test/db-secret-leak`, {
            headers: { 'X-Correlation-Id': 'corr-secret-test-111' },
          });
          assert.equal(dbRes.status, 500);
          assert.equal(dbRes.headers.get('x-correlation-id'), 'corr-secret-test-111');
          const dbJson = (await dbRes.json()) as { error: string; code: string; correlationId: string };
          assert.equal(dbJson.error, 'Unable to query user profile.');
          assert.equal(dbJson.code, 'INTERNAL_SERVER_ERROR');
          assert.equal(dbJson.correlationId, 'corr-secret-test-111');

          const dbRawText = JSON.stringify(dbJson);
          assert.equal(
            dbRawText.includes('SECRET_MARKER_SQL_INJECTION_EXPOSED'),
            false,
            '500 response body MUST NOT expose SQL query or secret marker'
          );
          assert.equal(
            dbRawText.includes('SECRET_TOKEN_MARKER'),
            false,
            '500 response body MUST NOT expose secret token marker'
          );
          assert.equal(
            dbRawText.includes('SELECT * FROM'),
            false,
            '500 response body MUST NOT expose raw SQL statement'
          );

          // 2. Synthetic filesystem path error with secret marker -> 500 with sanitized message
          const fsRes = await fetch(`${baseUrl}/api/test/fs-path-leak`, {
            headers: { 'X-Correlation-Id': 'corr-secret-test-222' },
          });
          assert.equal(fsRes.status, 500);
          const fsJson = (await fsRes.json()) as { error: string; code: string; correlationId: string };
          assert.equal(fsJson.error, 'Unable to access document storage.');
          assert.equal(fsJson.code, 'INTERNAL_SERVER_ERROR');
          assert.equal(fsJson.correlationId, 'corr-secret-test-222');

          const fsRawText = JSON.stringify(fsJson);
          assert.equal(
            fsRawText.includes('SECRET_MARKER_PATH_EXPOSED'),
            false,
            '500 response body MUST NOT expose file path or secret marker'
          );
          assert.equal(
            fsRawText.includes('/var/data/fahamni'),
            false,
            '500 response body MUST NOT expose internal file directory'
          );

          // 3. Safe domain 4xx error -> 400 with intentional domain error message & code preserved
          const domainRes = await fetch(`${baseUrl}/api/test/safe-domain-4xx`, {
            headers: { 'X-Correlation-Id': 'corr-secret-test-333' },
          });
          assert.equal(domainRes.status, 400);
          const domainJson = (await domainRes.json()) as { error: string; code: string; correlationId: string };
          assert.equal(domainJson.error, 'Email address is already in use.');
          assert.equal(domainJson.code, 'USER_EXISTS');
          assert.equal(domainJson.correlationId, 'corr-secret-test-333');
        } finally {
          await closeHttpServer(server);
        }
      }
    );

    await runTest(
      '16. CORS, Host, X-Forwarded-Proto, X-Forwarded-Host & TRUST_PROXY_HOPS security audit',
      async () => {
        const prodEnv = {
          ...makeValidProdEnv(fakeDistIndex),
          APP_URL: 'https://fahamni.example.dz',
          CORS_ALLOWED_ORIGINS: 'https://partner.fahamni.dz',
          TRUST_PROXY_HOPS: '1',
        };
        const prodConfig = validateStartupEnvironment(prodEnv, {
          requireDistIndex: true,
          distIndexPath: fakeDistIndex,
        });

        // 13. APP_URL origin automatically matches CORS allowed origins
        assert(prodConfig.allowedCorsOrigins.includes('https://fahamni.example.dz'));
        assert(prodConfig.allowedCorsOrigins.includes('https://partner.fahamni.dz'));

        // 12. TRUST_PROXY_HOPS bounds check: rejects >10 or negative
        assert.throws(
          () => validateStartupEnvironment({ ...prodEnv, TRUST_PROXY_HOPS: '99' }),
          /TRUST_PROXY_HOPS must be an integer between 0 and 10/
        );
        assert.throws(
          () => validateStartupEnvironment({ ...prodEnv, TRUST_PROXY_HOPS: '-1' }),
          /TRUST_PROXY_HOPS must be an integer between 0 and 10/
        );

        // 5. Production rejects localhost origins
        assert.equal(
          isOriginAllowed('http://localhost:3000', { headers: {}, get: () => '' } as any, prodConfig),
          false
        );
        assert.equal(
          isOriginAllowed('http://127.0.0.1:5173', { headers: {}, get: () => '' } as any, prodConfig),
          false
        );

        // 6. Non-production (dev/test) accepts localhost origins
        const devConfig = validateStartupEnvironment({ ...prodEnv, NODE_ENV: 'development' });
        assert.equal(
          isOriginAllowed('http://localhost:3000', { headers: {}, get: () => '' } as any, devConfig),
          true
        );

        // 8. Malicious origin with embedded credentials rejected
        assert.equal(
          isOriginAllowed('http://user:pass@fahamni.example.dz', { headers: {}, get: () => '' } as any, prodConfig),
          false
        );

        // 9. Malformed origin rejected
        assert.equal(
          isOriginAllowed('not-a-valid-url', { headers: {}, get: () => '' } as any, prodConfig),
          false
        );
        assert.equal(
          isOriginAllowed('javascript:alert(1)', { headers: {}, get: () => '' } as any, prodConfig),
          false
        );

        // 14. Fake X-Forwarded-Proto / Host spoofing when trust proxy is 0 is ignored
        const noTrustProxyConfig = validateStartupEnvironment({ ...prodEnv, TRUST_PROXY_HOPS: '0' });
        const fakeReq: any = {
          headers: { 'x-forwarded-proto': 'https' },
          protocol: 'http',
          get: (h: string) => (h.toLowerCase() === 'host' ? 'fake-host.com' : undefined),
        };
        // When trustProxyHops === 0, req.protocol ('http') is used rather than untrusted X-Forwarded-Proto
        assert.equal(
          isOriginAllowed('https://fake-host.com', fakeReq, noTrustProxyConfig),
          false,
          'When TRUST_PROXY_HOPS=0, untrusted X-Forwarded-Proto must NOT create a fake same-origin match'
        );

        // Server setup for HTTP preflight and CORS middleware tests
        const app = express();
        app.set('trust proxy', prodConfig.trustProxyHops);
        app.use(createCorsOriginMiddleware(prodConfig));
        app.get('/api/test-cors', (_req, res) => res.json({ ok: true }));

        const { server, baseUrl } = await listenEphemeral(app);
        try {
          // 1. Arbitrary cross-origin in production rejected with 403 CORS_ORIGIN_FORBIDDEN
          const arbitraryRes = await fetch(`${baseUrl}/api/test-cors`, {
            headers: { Origin: 'https://evil-hacker.com' },
          });
          assert.equal(arbitraryRes.status, 403);
          assert.equal(arbitraryRes.headers.get('access-control-allow-origin'), null);
          const arbJson = (await arbitraryRes.json()) as { code: string };
          assert.equal(arbJson.code, 'CORS_ORIGIN_FORBIDDEN');

          // 2. Missing Origin header allowed for server-to-server HTTP clients
          const noOriginRes = await fetch(`${baseUrl}/api/test-cors`);
          assert.equal(noOriginRes.status, 200);

          // 3. Allowed configured origin accepted
          const allowedRes = await fetch(`${baseUrl}/api/test-cors`, {
            headers: { Origin: 'https://partner.fahamni.dz' },
          });
          assert.equal(allowedRes.status, 200);
          assert.equal(allowedRes.headers.get('access-control-allow-origin'), 'https://partner.fahamni.dz');
          assert.equal(allowedRes.headers.get('access-control-allow-credentials'), 'true');
          // 7. Wildcard Origin is NEVER emitted
          assert.notEqual(allowedRes.headers.get('access-control-allow-origin'), '*');

          // 4. Same-origin request accepted
          const sameOriginRes = await fetch(`${baseUrl}/api/test-cors`, {
            headers: { Origin: 'https://fahamni.example.dz' },
          });
          assert.equal(sameOriginRes.status, 200);
          assert.equal(sameOriginRes.headers.get('access-control-allow-origin'), 'https://fahamni.example.dz');

          // 10. OPTIONS preflight returns 204 for allowed origin, 403 for disallowed origin
          const optionsOk = await fetch(`${baseUrl}/api/test-cors`, {
            method: 'OPTIONS',
            headers: { Origin: 'https://fahamni.example.dz' },
          });
          assert.equal(optionsOk.status, 204);
          assert.equal(optionsOk.headers.get('access-control-allow-origin'), 'https://fahamni.example.dz');

          const optionsBad = await fetch(`${baseUrl}/api/test-cors`, {
            method: 'OPTIONS',
            headers: { Origin: 'https://evil-preflight.com' },
          });
          assert.equal(optionsBad.status, 403);
          assert.equal(optionsBad.headers.get('access-control-allow-origin'), null);
        } finally {
          await closeHttpServer(server);
        }
      }
    );

    console.log(`\nAll ${passed} TASK 10 infrastructure & production security tests passed.\n`);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    await closeDatabasePool(3_000);
  }
}

main().catch(async (err) => {
  console.error('\nTest failure:', err);
  await closeDatabasePool(2_000).catch(() => undefined);
  process.exit(1);
});
