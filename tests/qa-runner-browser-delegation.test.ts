import 'dotenv/config';
import assert from 'node:assert/strict';
import os from 'node:os';
import type { SpawnSyncOptions } from 'node:child_process';
import {
  evaluateBrowserSuiteResult,
  runBrowserSuite,
  runQaSuite,
  type BrowserSpawnSyncFn,
} from '../scripts/run-qa-suite.ts';

let passedCount = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passedCount += 1;
  process.stdout.write('OK\n');
}

function makeErrno(code: string, message: string): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

async function main() {
  console.log(
    '=== [QA RUNNER BROWSER DELEGATION] tests/qa-runner-browser-delegation.test.ts ==='
  );

  const secretEnv: NodeJS.ProcessEnv = {
    ...process.env,
    SQL_DB_NAME_TEST: 'fahamni_test',
    DATABASE_URL: 'postgresql://neondb_owner:SuperSecretNeonPass99@ep-test.neon.tech/neondb',
    GEMINI_API_KEY: 'AIzaSyFakeSecretGeminiKey123456789012345',
    ADMIN_BOOTSTRAP_TOKEN: 'super_secret_admin_token_xyz',
  };

  // 1. Explicit exit code 0 succeeds and preserves stdio: 'inherit'
  await runTest('Exit code 0 succeeds and preserves inherited stdout/stderr', () => {
    const calls: Array<{ cmd: string; args: readonly string[]; opts: SpawnSyncOptions }> = [];
    const logs: string[] = [];
    const errors: string[] = [];

    const mockSpawn: BrowserSpawnSyncFn = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return {
        pid: 12345,
        output: [null, null, null],
        stdout: '',
        stderr: '',
        status: 0,
        signal: null,
        error: undefined,
      };
    };

    const outcome = runBrowserSuite({
      spawnSyncFn: mockSpawn,
      env: secretEnv,
      execPath: '/usr/local/bin/node',
      cwd: '/tmp/qa-repo',
      log: (m) => logs.push(m),
      logError: (m) => errors.push(m),
    });

    assert.equal(outcome.ok, true);
    assert.equal(outcome.exitCode, 0);
    assert.equal(outcome.reason, 'SUCCESS');
    assert.deepEqual(outcome.diagnostics, []);
    assert.equal(errors.length, 0);
    assert.equal(logs.length, 1);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, '/usr/local/bin/node');
    assert.deepEqual(calls[0].args, ['--import', 'tsx', 'scripts/run-browser-e2e.ts']);
    assert.equal(calls[0].opts.stdio, 'inherit');
    assert.equal(calls[0].opts.cwd, '/tmp/qa-repo');
    assert.equal(calls[0].opts.env, secretEnv);
  });

  // 2. Non-zero exit codes (1 and 2) fail closed with matching non-zero exit code
  await runTest('Non-zero exit codes (1, 2) fail with meaningful non-zero codes and diagnostics', () => {
    const errors1: string[] = [];
    const outcome1 = runBrowserSuite({
      spawnSyncFn: () => ({
        pid: 222,
        output: [null, null, Buffer.from('Playwright assertion failed on /api/auth')],
        status: 1,
        signal: null,
      }),
      env: secretEnv,
      log: () => undefined,
      logError: (m) => errors1.push(m),
    });

    assert.equal(outcome1.ok, false);
    assert.equal(outcome1.exitCode, 1);
    assert.equal(outcome1.reason, 'NON_ZERO_EXIT');
    assert.ok(errors1.some((line) => line.includes('non-zero exit code 1')));
    assert.ok(errors1.some((line) => line.includes('Playwright assertion failed')));

    const outcome2 = evaluateBrowserSuiteResult({
      status: 2,
      signal: null,
      output: [null, null, null],
    });
    assert.equal(outcome2.ok, false);
    assert.equal(outcome2.exitCode, 2);
    assert.equal(outcome2.reason, 'NON_ZERO_EXIT');
  });

  // 3. ENOENT spawn failure
  await runTest('ENOENT spawn error fails closed with exit code 127 and actionable diagnostics', () => {
    const errors: string[] = [];
    const outcome = runBrowserSuite({
      spawnSyncFn: () => ({
        pid: 0,
        output: [],
        status: null,
        signal: null,
        error: makeErrno('ENOENT', 'spawnSync /missing/node ENOENT'),
      }),
      env: secretEnv,
      log: () => undefined,
      logError: (m) => errors.push(m),
    });

    assert.equal(outcome.ok, false);
    assert.equal(outcome.exitCode, 127);
    assert.equal(outcome.reason, 'SPAWN_ERROR');
    assert.ok(errors.some((line) => line.includes('ENOENT')));
    assert.ok(errors.some((line) => line.includes('scripts/run-browser-e2e.ts')));
    const combined = errors.join('\n');
    assert.ok(!combined.includes('SuperSecretNeonPass99'));
    assert.ok(!combined.includes('AIzaSyFakeSecretGeminiKey'));
    assert.ok(!combined.includes('super_secret_admin_token_xyz'));
  });

  // 4. EAGAIN spawn failure
  await runTest('EAGAIN spawn error fails closed with non-zero exit code and resource hint', () => {
    const errors: string[] = [];
    const outcome = runBrowserSuite({
      spawnSyncFn: () => ({
        pid: 0,
        output: [],
        status: null,
        signal: null,
        error: makeErrno('EAGAIN', 'spawnSync node EAGAIN'),
      }),
      env: secretEnv,
      log: () => undefined,
      logError: (m) => errors.push(m),
    });

    assert.equal(outcome.ok, false);
    assert.equal(outcome.exitCode, 1);
    assert.equal(outcome.reason, 'SPAWN_ERROR');
    assert.ok(errors.some((line) => line.includes('EAGAIN')));
    assert.ok(errors.some((line) => line.includes('ulimit') || line.includes('resource limits')));
  });

  // 5. Null status without error or signal
  await runTest('Null exit status fails closed with exit code 1 instead of defaulting to 0', () => {
    const errors: string[] = [];
    const outcome = runBrowserSuite({
      spawnSyncFn: () => ({
        pid: 333,
        output: [null, null, null],
        status: null,
        signal: null,
        error: undefined,
      }),
      env: secretEnv,
      log: () => undefined,
      logError: (m) => errors.push(m),
    });

    assert.equal(outcome.ok, false);
    assert.equal(outcome.exitCode, 1);
    assert.equal(outcome.reason, 'NULL_STATUS');
    assert.ok(errors.some((line) => line.includes('status=null')));
  });

  // 6. Signal termination (SIGTERM / SIGKILL, even if status is unexpectedly 0)
  await runTest('Signal termination fails closed with 128 + signal number exit code', () => {
    const errorsSigterm: string[] = [];
    const sigtermOutcome = runBrowserSuite({
      spawnSyncFn: () => ({
        pid: 444,
        output: [null, '', 'Killed during Chromium test'],
        status: null,
        signal: 'SIGTERM',
      }),
      env: secretEnv,
      log: () => undefined,
      logError: (m) => errorsSigterm.push(m),
    });

    assert.equal(sigtermOutcome.ok, false);
    assert.equal(sigtermOutcome.reason, 'SIGNAL_TERMINATED');
    assert.equal(sigtermOutcome.exitCode, 128 + os.constants.signals.SIGTERM);
    assert.ok(errorsSigterm.some((line) => line.includes('SIGTERM')));

    // Edge case: signal present even when status happens to be 0 must still fail
    const sigkillWeirdOutcome = evaluateBrowserSuiteResult({
      status: 0,
      signal: 'SIGKILL',
      output: [],
    });
    assert.equal(sigkillWeirdOutcome.ok, false);
    assert.equal(sigkillWeirdOutcome.reason, 'SIGNAL_TERMINATED');
    assert.equal(sigkillWeirdOutcome.exitCode, 128 + os.constants.signals.SIGKILL);
  });

  // 7. Unexpected process errors & secret redaction in diagnostics/output
  await runTest('Unexpected process errors & thrown spawnSync exceptions fail closed and redact secrets', () => {
    // 7a. Generic Error returned in spawnSyncResult.error alongside secret-bearing output
    const errorsA: string[] = [];
    const outcomeA = runBrowserSuite({
      spawnSyncFn: () => ({
        pid: 0,
        status: 0, // Must NOT allow exit 0 when error is populated
        signal: null,
        output: [
          null,
          'Starting runner with DATABASE_URL=postgresql://u:LeakyPw1@neon.tech/db',
          'Fatal error GEMINI_API_KEY=AIzaSyLeakyKey123456789012345',
        ],
        error: new Error(
          'Unexpected failure connecting postgresql://u:LeakyPw2@neon.tech/db token=Bearer secret_tok_999'
        ),
      }),
      env: secretEnv,
      log: () => undefined,
      logError: (m) => errorsA.push(m),
    });

    assert.equal(outcomeA.ok, false);
    assert.equal(outcomeA.exitCode, 1);
    assert.equal(outcomeA.reason, 'SPAWN_ERROR');
    const textA = errorsA.join('\n');
    assert.ok(!textA.includes('LeakyPw1'));
    assert.ok(!textA.includes('LeakyPw2'));
    assert.ok(!textA.includes('AIzaSyLeakyKey'));
    assert.ok(!textA.includes('secret_tok_999'));
    assert.ok(textA.includes('[REDACTED]'));

    // 7b. Synchronous exception thrown by spawnSync itself
    const errorsB: string[] = [];
    const outcomeB = runBrowserSuite({
      spawnSyncFn: () => {
        throw new Error('Unexpected synchronous spawn explosion');
      },
      env: secretEnv,
      log: () => undefined,
      logError: (m) => errorsB.push(m),
    });

    assert.equal(outcomeB.ok, false);
    assert.equal(outcomeB.exitCode, 1);
    assert.equal(outcomeB.reason, 'SPAWN_ERROR');
    assert.ok(errorsB.some((line) => line.includes('Unexpected synchronous spawn explosion')));
  });

  // 8. Regression test: unsuccessful browser-suite launch through runQaSuite(--suite=browser) NEVER returns 0
  await runTest('Regression: unsuccessful browser-suite launch via runQaSuite(--suite=browser) never returns success (0)', async () => {
    const prevTestDb = process.env.SQL_DB_NAME_TEST;
    process.env.SQL_DB_NAME_TEST = 'fahamni_test';

    try {
      const failureCases: Array<{
        label: string;
        mockReturn: ReturnType<BrowserSpawnSyncFn>;
        expectedCode: number;
      }> = [
        {
          label: 'ENOENT never executed',
          mockReturn: { status: null, signal: null, error: makeErrno('ENOENT', 'not found'), output: [] },
          expectedCode: 127,
        },
        {
          label: 'null exit status',
          mockReturn: { status: null, signal: null, output: [null, null, null] },
          expectedCode: 1,
        },
        {
          label: 'SIGTERM signal kill',
          mockReturn: { status: null, signal: 'SIGTERM', output: [] },
          expectedCode: 128 + os.constants.signals.SIGTERM,
        },
        {
          label: 'non-zero exit 1',
          mockReturn: { status: 1, signal: null, output: [] },
          expectedCode: 1,
        },
      ];

      for (const tc of failureCases) {
        const observedExitCodes: number[] = [];
        await runQaSuite({
          argv: ['--suite=browser'],
          browserDeps: {
            spawnSyncFn: () => tc.mockReturn,
            env: secretEnv,
            log: () => undefined,
            logError: () => undefined,
          },
          exitFn: (code) => {
            observedExitCodes.push(code);
          },
        });

        assert.equal(observedExitCodes.length, 1, `Case "${tc.label}" must exit once`);
        assert.notEqual(observedExitCodes[0], 0, `Case "${tc.label}" must NEVER exit 0`);
        assert.equal(observedExitCodes[0], tc.expectedCode);
      }

      // Control: explicit exit code 0 passes via runQaSuite
      const successExitCodes: number[] = [];
      await runQaSuite({
        argv: ['--suite=browser'],
        browserDeps: {
          spawnSyncFn: () => ({ status: 0, signal: null, output: [null, null, null] }),
          env: secretEnv,
          log: () => undefined,
          logError: () => undefined,
        },
        exitFn: (code) => {
          successExitCodes.push(code);
        },
      });
      assert.deepEqual(successExitCodes, [0]);
    } finally {
      if (prevTestDb !== undefined) {
        process.env.SQL_DB_NAME_TEST = prevTestDb;
      } else {
        delete process.env.SQL_DB_NAME_TEST;
      }
    }
  });

  console.log(`\nALL ${passedCount}/${passedCount} QA RUNNER BROWSER DELEGATION TESTS PASSED.`);
}

main().catch((err) => {
  console.error('QA runner browser delegation test failed:', err);
  process.exit(1);
});
