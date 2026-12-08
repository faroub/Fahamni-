import { spawn } from 'child_process';
import crypto from 'node:crypto';

process.env.SQL_HOST = process.env.SQL_HOST || '127.0.0.1';
process.env.SQL_PORT = process.env.SQL_PORT || '5432';
process.env.SQL_USER = process.env.SQL_USER || 'postgres';
process.env.SQL_PASSWORD = process.env.SQL_PASSWORD || 'postgres_test_password';
process.env.SQL_ADMIN_USER = process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres';
process.env.SQL_ADMIN_PASSWORD =
  process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD || 'postgres_test_password';
process.env.SQL_DB_NAME = process.env.SQL_DB_NAME || 'fahamni_test';

const E2E_DIST_DIR = 'dist-e2e';

/**
 * Runs a child process without ever blocking this process' event loop.
 *
 * The QA server lives in this very process, so a synchronous `spawnSync` would
 * starve the HTTP server while the browser suite runs and every navigation
 * would time out.
 */
function runCommand(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv } = {}
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: options.env ?? process.env,
      shell: process.platform === 'win32',
    });
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function main() {
  const { setupIsolatedQaDatabase } = await import('./qa-db-setup.ts');
  const {
    assertIsolatedTestDatabase,
    createE2eTokenVerifier,
    createTempDocStorageRoot,
    startRealQaServer,
  } = await import('../tests/helpers/qaFixtures.ts');

  const targetTestDb = process.env.SQL_DB_NAME!;

  console.log(`[browser-e2e] Preparing isolated test database "${targetTestDb}"...`);
  await setupIsolatedQaDatabase();
  await assertIsolatedTestDatabase();

  // The salt is generated at runtime and never persisted, so no reusable test
  // credential exists in the repository. The Playwright process receives it
  // through the environment and the server validates it on every request.
  const tokenSalt = crypto.randomBytes(32).toString('hex');

  console.log('[browser-e2e] Building the E2E frontend bundle (Firebase SDK mocked)...');
  await runCommand('npm', ['run', 'build:e2e'], { env: process.env });

  const tempDocs = createTempDocStorageRoot();

  console.log('[browser-e2e] Starting Express QA server...');
  const server = await startRealQaServer({
    envOverrides: {
      NODE_ENV: 'test',
      MOUNT_FRONTEND: 'true',
      SERVE_STATIC_DIST: 'true',
      FRONTEND_DIST_DIR: E2E_DIST_DIR,
      // Keep the browser run readable: the access log would otherwise bury the
      // Playwright output.
      LOG_LEVEL: process.env.LOG_LEVEL || 'error',
    },
    verifyIdToken: createE2eTokenVerifier({ salt: tokenSalt }),
  });

  console.log(`[browser-e2e] QA Server listening on ${server.baseUrl}`);

  try {
    console.log('[browser-e2e] Executing Playwright browser test suite...');
    const exitCode = await runCommand(
      'npx',
      ['playwright', 'test', ...process.argv.slice(2)],
      {
        env: {
          ...process.env,
          E2E_BASE_URL: server.baseUrl,
          E2E_TOKEN_SALT: tokenSalt,
          SQL_DB_NAME: targetTestDb,
        },
      }
    );

    if (exitCode !== 0) {
      console.error(`[browser-e2e] Playwright tests failed with exit code ${exitCode}`);
      process.exit(exitCode);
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
