import 'dotenv/config';
import assert from 'node:assert/strict';
import { StartupConfigError, validateStartupEnvironment } from '../src/lib/envConfig.ts';
import { FIREBASE_PROJECT_ID } from '../src/lib/firebase-admin.ts';

function overrideEnv(vars: Record<string, string | undefined>) {
  const originals = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    if (originals.has(key)) continue;
    originals.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return () => {
    for (const [key, orig] of originals) {
      if (orig === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = orig;
      }
    }
  };
}

let passedCount = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  process.stdout.write(`  - ${name} ... `);
  try {
    await fn();
    process.stdout.write('OK\n');
    passedCount += 1;
  } catch (err) {
    process.stdout.write('FAIL\n');
    throw err;
  }
}

async function main() {
  console.log('\n=== FIREBASE PROJECT CONFIGURATION REGRESSION TESTS ===\n');
  console.log(`  Authoritative Firebase projectId: ${FIREBASE_PROJECT_ID}`);

  // 1. Matching project configuration: env override equals the authoritative ID -> startup succeeds.
  await runTest(
    '1. Matching FIREBASE_PROJECT_ID (env equals firebase-applet-config.json) is accepted',
    () => {
      const cleanup = overrideEnv({
        NODE_ENV: 'development',
        FIREBASE_PROJECT_ID,
      });
      const config = validateStartupEnvironment();
      assert.equal(config.firebaseProjectId, FIREBASE_PROJECT_ID);
      cleanup();
    }
  );

  // 2. No env override at all -> startup succeeds using the JSON-authoritative projectId.
  await runTest(
    '2. Absent FIREBASE_PROJECT_ID env falls back to the JSON-authoritative projectId',
    () => {
      const cleanup = overrideEnv({
        NODE_ENV: 'development',
        FIREBASE_PROJECT_ID: undefined,
      });
      const config = validateStartupEnvironment();
      assert.equal(config.firebaseProjectId, FIREBASE_PROJECT_ID);
      cleanup();
    }
  );

  // 3. Conflicting project configuration: env override differs from authoritative ID -> fail startup.
  await runTest(
    '3. Conflicting FIREBASE_PROJECT_ID (env differs from firebase-applet-config.json) fails startup',
    () => {
      const cleanup = overrideEnv({
        NODE_ENV: 'development',
        FIREBASE_PROJECT_ID: 'evil-other-project',
      });
      let threw = false;
      try {
        validateStartupEnvironment();
      } catch (err) {
        threw = true;
        assert.ok(err instanceof StartupConfigError, 'expected a StartupConfigError');
        assert.ok(
          (err as { message?: string }).message?.includes('conflicts'),
          'error must report the FIREBASE_PROJECT_ID conflict'
        );
        assert.ok(
          (err as { message?: string }).message?.includes(FIREBASE_PROJECT_ID),
          'error must name the authoritative projectId'
        );
        assert.ok(
          (err as { message?: string }).message?.includes('evil-other-project'),
          'error must name the conflicting env projectId'
        );
      }
      assert.equal(threw, true, 'expected validateStartupEnvironment to throw on conflicting projectId');
      cleanup();
    }
  );

  // 4. Whitespace-padded conflicting env is trimmed before comparison and still rejected when different.
  await runTest(
    '4. Whitespace-padded conflicting FIREBASE_PROJECT_ID is still rejected',
    () => {
      const cleanup = overrideEnv({
        NODE_ENV: 'development',
        FIREBASE_PROJECT_ID: `  ${FIREBASE_PROJECT_ID}  `,
      });
      const config = validateStartupEnvironment();
      assert.equal(config.firebaseProjectId, FIREBASE_PROJECT_ID);
      cleanup();
    }
  );

  console.log(`\n=== Tested: ${passedCount} / ${passedCount} ===\n`);
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
