import { execSync, spawnSync } from 'child_process';

process.env.SQL_HOST = process.env.SQL_HOST || '127.0.0.1';
process.env.SQL_PORT = process.env.SQL_PORT || '5432';
process.env.SQL_USER = process.env.SQL_USER || 'postgres';
process.env.SQL_PASSWORD = process.env.SQL_PASSWORD || 'postgres_test_password';
process.env.SQL_ADMIN_USER = process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres';
process.env.SQL_ADMIN_PASSWORD =
  process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD || 'postgres_test_password';
process.env.SQL_DB_NAME = process.env.SQL_DB_NAME || 'fahamni_test';

async function main() {
  const { setupIsolatedQaDatabase } = await import('./qa-db-setup.ts');
  const { assertIsolatedTestDatabase, createTempDocStorageRoot, startRealQaServer } = await import(
    '../tests/helpers/qaFixtures.ts'
  );

  const targetTestDb = process.env.SQL_DB_NAME!;

  console.log(`[browser-e2e] Preparing isolated test database "${targetTestDb}"...`);
  await setupIsolatedQaDatabase();
  await assertIsolatedTestDatabase();

  console.log('[browser-e2e] Building production bundle for fast browser test execution...');
  execSync('npm run build', { stdio: 'inherit', env: process.env });

  const tempDocs = createTempDocStorageRoot();

  console.log('[browser-e2e] Starting Express QA server...');
  const server = await startRealQaServer({
    envOverrides: {
      NODE_ENV: 'test',
      MOUNT_FRONTEND: 'true',
      SERVE_STATIC_DIST: 'true',
    },
  });

  console.log(`[browser-e2e] QA Server listening on ${server.baseUrl}`);

  try {
    console.log('[browser-e2e] Executing Playwright browser test suite...');
    const result = spawnSync('npx', ['playwright', 'test'], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: {
        ...process.env,
        E2E_BASE_URL: server.baseUrl,
        SQL_DB_NAME: targetTestDb,
      },
    });

    if (result.status !== 0) {
      console.error(`[browser-e2e] Playwright tests failed with exit code ${result.status}`);
      process.exit(result.status ?? 1);
    }

    console.log('[browser-e2e] All Playwright browser E2E workflows passed successfully!');
  } finally {
    tempDocs.restore();
    await server.close().catch(() => {});
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[browser-e2e] Test runner failed:', err);
    process.exit(1);
  });
