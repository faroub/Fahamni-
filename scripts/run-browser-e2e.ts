import { spawn } from 'child_process';
import crypto from 'node:crypto';
import { checkPostgresPreflight, formatPreflightFailureMessage, setupIsolatedQaDatabase } from './qa-db-setup.ts';

process.env.SQL_HOST = process.env.SQL_HOST || '127.0.0.1';
process.env.SQL_PORT = process.env.SQL_PORT || '5432';
process.env.SQL_USER = process.env.SQL_USER || 'postgres';
process.env.SQL_PASSWORD = process.env.SQL_PASSWORD || 'postgres_test_password';
process.env.SQL_ADMIN_USER = process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres';
process.env.SQL_ADMIN_PASSWORD =
  process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD || 'postgres_test_password';
process.env.SQL_DB_NAME = process.env.SQL_DB_NAME || 'fahamni_test';

const E2E_DIST_DIR = 'dist-e2e';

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

async function verifyChromiumAvailability(): Promise<boolean> {
  try {
    const code = await runCommand('npx', ['playwright', '--version'], {
      env: { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' },
    });
    return code === 0;
  } catch {
    return false;
  }
}

async function ensureChromiumInstalled(): Promise<void> {
  console.log('[browser-e2e] Preflight: Verifying Playwright Chromium browser engine...');
  const available = await verifyChromiumAvailability();
  if (!available) {
    console.log('[browser-e2e] Chromium engine missing. Installing Playwright Chromium deterministically...');
    const installCode = await runCommand('npx', ['playwright', 'install', 'chromium']);
    if (installCode !== 0) {
      throw new Error(
        '[SETUP_FAILURE] Failed to install Playwright Chromium. Run "npm run test:browser:install" manually.'
      );
    }
  }
}

async function main() {
  const targetTestDb = (process.env.SQL_DB_NAME || '').trim();

  // 1. Environment & Database Safety Preflight
  console.log(`[browser-e2e] Preflight: Verifying database environment for "${targetTestDb}"...`);
  if (!targetTestDb.endsWith('_test')) {
    console.error(
      formatPreflightFailureMessage({
        ok: false,
        host: process.env.SQL_HOST!,
        port: Number(process.env.SQL_PORT!),
        user: process.env.SQL_USER!,
        database: targetTestDb,
        errorType: 'NON_TEST_DB',
      })
    );
    process.exit(1);
  }

  const preflight = await checkPostgresPreflight(targetTestDb, { retries: 5, delayMs: 1000 });
  if (!preflight.ok) {
    console.error(formatPreflightFailureMessage(preflight));
    process.exit(1);
  }

  // 2. Playwright Chromium Engine Preflight
  await ensureChromiumInstalled();

  const {
    assertIsolatedTestDatabase,
    createE2eTokenVerifier,
    createTempDocStorageRoot,
    startRealQaServer,
  } = await import('../tests/helpers/qaFixtures.ts');

  console.log(`[browser-e2e] Preparing isolated test database "${targetTestDb}"...`);
  await setupIsolatedQaDatabase();
  await assertIsolatedTestDatabase();

  const tokenSalt = crypto.randomBytes(32).toString('hex');

  console.log('[browser-e2e] Building the E2E frontend bundle (Firebase SDK mocked)...');
  const buildCode = await runCommand('npm', ['run', 'build:e2e'], { env: process.env });
  if (buildCode !== 0) {
    throw new Error('[SETUP_FAILURE] Failed to build the E2E frontend bundle.');
  }

  let tempDocs: ReturnType<typeof createTempDocStorageRoot> | null = null;
  let server: Awaited<ReturnType<typeof startRealQaServer>> | null = null;
  let playwrightExitCode = 0;
  let cleanupError: unknown = null;

  try {
    tempDocs = createTempDocStorageRoot();
    console.log('[browser-e2e] Starting Express QA server...');
    server = await startRealQaServer({
      envOverrides: {
        NODE_ENV: 'test',
        MOUNT_FRONTEND: 'true',
        SERVE_STATIC_DIST: 'true',
        FRONTEND_DIST_DIR: E2E_DIST_DIR,
        LOG_LEVEL: process.env.LOG_LEVEL || 'error',
      },
      verifyIdToken: createE2eTokenVerifier({ salt: tokenSalt }),
    });

    console.log(`[browser-e2e] QA Server listening on ${server.baseUrl}`);

    // Health probe preflight check
    const healthCheck = await fetch(`${server.baseUrl}/api/health`);
    if (healthCheck.status !== 200) {
      throw new Error(`[SETUP_FAILURE] QA server health probe failed with status ${healthCheck.status}`);
    }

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
      playwrightExitCode = exitCode;
    } else {
      console.log('[browser-e2e] All Playwright browser E2E workflows passed successfully!');
    }
  } finally {
    if (tempDocs) {
      try {
        tempDocs.restore();
      } catch (err) {
        cleanupError = err;
        console.error('[browser-e2e] Cleanup error restoring temp document storage:', err);
      }
    }
    if (server) {
      try {
        await server.close();
      } catch (err) {
        if (!cleanupError) cleanupError = err;
        console.error('[browser-e2e] Cleanup error closing QA server:', err);
      }
    }
  }

  if (cleanupError) {
    console.error('[browser-e2e] One or more cleanup operations failed (see above).');
  }
  process.exit(playwrightExitCode);
}

main()
  .then(() => {})
  .catch((err) => {
    console.error('[browser-e2e] Test runner failed:', err);
    process.exit(1);
  });
