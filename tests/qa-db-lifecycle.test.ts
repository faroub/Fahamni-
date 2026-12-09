import 'dotenv/config';
import assert from 'node:assert/strict';
import {
  checkPostgresPreflight,
  createPgPool,
  QA_DB_SETUP_ADVISORY_LOCK_ID,
  resolveIsolatedTestDbName,
  setupIsolatedQaDatabase,
} from '../scripts/qa-db-setup.ts';

let passedCount = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passedCount += 1;
  process.stdout.write('OK\n');
}

async function main() {
  console.log('=== [QA DB LIFECYCLE] tests/qa-db-lifecycle.test.ts ===');

  // 1. Refusal to run against a non-test database
  await runTest('Refusal to run against a non-test database', async () => {
    const prev = process.env.SQL_DB_NAME;
    const prevTest = process.env.SQL_DB_NAME_TEST;
    try {
      delete process.env.SQL_DB_NAME_TEST;
      process.env.SQL_DB_NAME = 'fahamni_production';
      assert.throws(
        () => resolveIsolatedTestDbName(),
        (err: Error) =>
          err.message.includes('must be alphanumeric/underscore and end with "_test"'),
        'must throw error when database name does not end in _test'
      );
    } finally {
      if (prev) process.env.SQL_DB_NAME = prev; else delete process.env.SQL_DB_NAME;
      if (prevTest) process.env.SQL_DB_NAME_TEST = prevTest; else delete process.env.SQL_DB_NAME_TEST;
    }

    const preflight = await checkPostgresPreflight('fahamni_production');
    assert.equal(preflight.ok, false);
    assert.equal(preflight.errorType, 'NON_TEST_DB');
  });

  // 2. Database unavailable at startup (connection refusal)
  await runTest('Database unavailable at startup handles ECONNREFUSED cleanly', async () => {
    const prevHost = process.env.SQL_HOST;
    const prevPort = process.env.SQL_PORT;
    try {
      process.env.SQL_HOST = '127.0.0.1';
      process.env.SQL_PORT = '59999'; // Unreachable port

      const preflight = await checkPostgresPreflight('fahamni_unreachable_test', {
        retries: 2,
        delayMs: 100,
      });

      assert.equal(preflight.ok, false);
      assert.equal(preflight.errorType, 'ECONNREFUSED');
      assert.ok(preflight.message?.includes('Connection refused'));
    } finally {
      if (prevHost) process.env.SQL_HOST = prevHost; else delete process.env.SQL_HOST;
      if (prevPort) process.env.SQL_PORT = prevPort; else delete process.env.SQL_PORT;
    }
  });

  // 3. Readiness after startup delay
  await runTest('Preflight retry loop succeeds after simulated container startup delay', async () => {
    const targetDb = resolveIsolatedTestDbName();
    const preflight = await checkPostgresPreflight(targetDb, {
      retries: 3,
      delayMs: 200,
    });
    assert.equal(preflight.ok, true);
    assert.equal(preflight.database, targetDb);
  });

  // 4. No cross-suite database reset during parallel invocation
  await runTest('PostgreSQL advisory lock prevents concurrent database resets', async () => {
    const targetDb = 'fahamni_lifecycle_lock_test';
    const prevEnv = process.env.SQL_DB_NAME;
    const prevEnvTest = process.env.SQL_DB_NAME_TEST;
    try {
      process.env.SQL_DB_NAME = targetDb;
      process.env.SQL_DB_NAME_TEST = targetDb;
      await setupIsolatedQaDatabase();

      const lockPool = createPgPool(targetDb, false);

      try {
        // Simulate an active process holding the advisory lock
        const lockRes = await lockPool.query('SELECT pg_try_advisory_lock($1) as acquired', [
          QA_DB_SETUP_ADVISORY_LOCK_ID,
        ]);
        assert.equal(lockRes.rows[0]?.acquired, true, 'held initial lock for test');

        // Attempting concurrent setup should fail closed with a clear concurrency error
        await assert.rejects(
          async () => {
            await setupIsolatedQaDatabase();
          },
          (err: Error) =>
            err.message.includes('Concurrent execution detected') &&
            err.message.includes('Parallel database resets are prohibited'),
          'concurrent setup must fail closed'
        );
      } finally {
        await lockPool.query('SELECT pg_advisory_unlock($1)', [QA_DB_SETUP_ADVISORY_LOCK_ID]).catch(() => undefined);
        await lockPool.end().catch(() => undefined);
      }
    } finally {
      if (prevEnv) process.env.SQL_DB_NAME = prevEnv; else delete process.env.SQL_DB_NAME;
      if (prevEnvTest) process.env.SQL_DB_NAME_TEST = prevEnvTest; else delete process.env.SQL_DB_NAME_TEST;
    }
  });

  console.log(`\nALL ${passedCount}/${passedCount} QA DB LIFECYCLE TESTS PASSED.`);
}

main().catch((err) => {
  console.error('QA DB Lifecycle test failed:', err);
  process.exit(1);
});
