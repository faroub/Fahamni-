import './helpers/jsdomSetup.ts';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  assertNotForbiddenSecurityKey,
  clearAuthoritativeStorageItem,
  getParsedStorageItem,
  isStorageAvailable,
  safeGetRawStorageItem,
  safeRemoveRawStorageItem,
  safeSetRawStorageItem,
  saveAuthoritativeStorageItem,
  setParsedStorageItem,
  syncAuthoritativeStorageItem,
} from '../src/lib/browserStorage.ts';

let passedCount = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passedCount += 1;
  process.stdout.write('OK\n');
}

const sampleSchema = z
  .object({
    name: z.string().min(1).max(50),
    count: z.number().int().min(0).max(100),
  })
  .strict();

async function main() {
  console.log('=== [BROWSER STORAGE UTILITY] tests/browser-storage.test.ts ===');

  // 1. Malformed JSON handling
  await runTest('Malformed JSON is rejected and cleared automatically', async () => {
    window.localStorage.setItem('test_malformed', '{ name: bad json }');
    const loaded = getParsedStorageItem('localStorage', 'test_malformed', sampleSchema);
    assert.equal(loaded, null);
    assert.equal(window.localStorage.getItem('test_malformed'), null, 'Corrupt key must be unlinked');
  });

  // 2. Valid JSON with wrong fields / types
  await runTest('Valid JSON with invalid types is rejected and cleared', async () => {
    window.localStorage.setItem('test_bad_types', JSON.stringify({ name: 'Alpha', count: -50 }));
    const loaded = getParsedStorageItem('localStorage', 'test_bad_types', sampleSchema);
    assert.equal(loaded, null);
    assert.equal(window.localStorage.getItem('test_bad_types'), null);
  });

  // 3. Unknown extra fields (fails strict Zod schema)
  await runTest('Unknown extra fields fail strict Zod schema and trigger storage purge', async () => {
    const payloadWithExtra = {
      name: 'Alpha',
      count: 10,
      unknownHackField: 'hacked',
    };
    window.localStorage.setItem('test_unknown_field', JSON.stringify(payloadWithExtra));
    const loaded = getParsedStorageItem('localStorage', 'test_unknown_field', sampleSchema);
    assert.equal(loaded, null);
    assert.equal(window.localStorage.getItem('test_unknown_field'), null);
  });

  // 4. Excessive length bounds
  await runTest('Excessive string length is rejected by schema', async () => {
    const longStringSchema = z.string().max(20);
    const setOk = setParsedStorageItem('localStorage', 'test_long_string', longStringSchema, 'a'.repeat(25));
    assert.equal(setOk, false, 'setItem must return false for out-of-bounds length');

    window.localStorage.setItem('test_long_string', JSON.stringify('a'.repeat(25)));
    const loaded = getParsedStorageItem('localStorage', 'test_long_string', longStringSchema);
    assert.equal(loaded, null);
  });

  // 5. Stale schema version rejection
  await runTest('Stale schema version number causes item rejection and cleanup', async () => {
    const staleEnvelope = {
      schemaVersion: 0, // Current expected is 1
      payload: { name: 'Alpha', count: 10 },
    };
    window.localStorage.setItem('test_stale_ver', JSON.stringify(staleEnvelope));
    const loaded = getParsedStorageItem('localStorage', 'test_stale_ver', sampleSchema, { version: 1 });
    assert.equal(loaded, null);
    assert.equal(window.localStorage.getItem('test_stale_ver'), null);
  });

  // 6. Conflicting sessionStorage and localStorage values (authoritative sync)
  await runTest('SessionStorage is authoritative when syncing conflicting values with localStorage', async () => {
    window.sessionStorage.clear();
    window.localStorage.clear();

    const configSession = { name: 'SessionPrimary', count: 10 };
    const configLocal = { name: 'LocalSecondary', count: 20 };

    setParsedStorageItem('sessionStorage', 'test_sync_key', sampleSchema, configSession);
    setParsedStorageItem('localStorage', 'test_sync_key', sampleSchema, configLocal);

    const synced = syncAuthoritativeStorageItem('test_sync_key', sampleSchema);
    assert.ok(synced);
    assert.equal(synced.name, 'SessionPrimary', 'sessionStorage must be authoritative');

    // LocalStorage must be updated to match authoritative sessionStorage
    const updatedLocal = getParsedStorageItem('localStorage', 'test_sync_key', sampleSchema);
    assert.equal(updatedLocal?.name, 'SessionPrimary');
  });

  // 7. Hydrating missing sessionStorage from valid localStorage
  await runTest('Hydrates missing sessionStorage from valid localStorage backup', async () => {
    window.sessionStorage.clear();
    window.localStorage.clear();

    const configLocal = { name: 'BackupLocal', count: 50 };
    setParsedStorageItem('localStorage', 'test_backup_key', sampleSchema, configLocal);

    const synced = syncAuthoritativeStorageItem('test_backup_key', sampleSchema);
    assert.ok(synced);
    assert.equal(synced.name, 'BackupLocal');

    const hydratedSession = getParsedStorageItem('sessionStorage', 'test_backup_key', sampleSchema);
    assert.equal(hydratedSession?.name, 'BackupLocal');
  });

  // 8. Storage Security Violation (Forbidden Keys)
  await runTest('Forbidden security keys for authorization or payment state throw errors', async () => {
    const forbiddenKeys = ['role', 'isAdmin', 'credits_dzd', 'plan_tier'];
    for (const key of forbiddenKeys) {
      assert.throws(
        () => assertNotForbiddenSecurityKey(key),
        /Security violation: browser storage cannot be used for sensitive key/
      );
    }
  });

  // 9. Storage throwing SecurityError / Private Browsing mode safe handling
  await runTest('Safari Private Browsing mode / storage SecurityError handled gracefully without crashing', async () => {
    const origStorage = window.localStorage;

    try {
      // Simulate Safari Private Browsing mode where setItem throws SecurityError DOMException
      Object.defineProperty(window, 'localStorage', {
        value: {
          getItem: () => {
            throw new DOMException('The operation is insecure.', 'SecurityError');
          },
          setItem: () => {
            throw new DOMException('The operation is insecure.', 'SecurityError');
          },
          removeItem: () => {
            throw new DOMException('The operation is insecure.', 'SecurityError');
          },
        },
        writable: true,
        configurable: true,
      });

      assert.equal(isStorageAvailable('localStorage'), false);
      assert.equal(safeGetRawStorageItem('localStorage', 'any_key'), null);
      assert.equal(safeSetRawStorageItem('localStorage', 'any_key', 'val'), false);
      assert.equal(getParsedStorageItem('localStorage', 'any_key', sampleSchema), null);
      assert.equal(setParsedStorageItem('localStorage', 'any_key', sampleSchema, { name: 'A', count: 1 }), false);
    } finally {
      Object.defineProperty(window, 'localStorage', {
        value: origStorage,
        writable: true,
        configurable: true,
      });
    }
  });

  // 10. Both localStorage and sessionStorage unavailable simultaneously
  await runTest('Both localStorage and sessionStorage unavailable handled gracefully without crashing', async () => {
    const origLocal = window.localStorage;
    const origSession = window.sessionStorage;

    try {
      const securityErrStorage = {
        getItem: () => { throw new DOMException('Insecure', 'SecurityError'); },
        setItem: () => { throw new DOMException('Insecure', 'SecurityError'); },
        removeItem: () => { throw new DOMException('Insecure', 'SecurityError'); },
        clear: () => { throw new DOMException('Insecure', 'SecurityError'); },
      };

      Object.defineProperty(window, 'localStorage', { value: securityErrStorage, writable: true, configurable: true });
      Object.defineProperty(window, 'sessionStorage', { value: securityErrStorage, writable: true, configurable: true });

      assert.equal(isStorageAvailable('localStorage'), false);
      assert.equal(isStorageAvailable('sessionStorage'), false);
      assert.equal(syncAuthoritativeStorageItem('sync_both_unavailable', sampleSchema), null);
      clearAuthoritativeStorageItem('clear_both_unavailable');
    } finally {
      Object.defineProperty(window, 'localStorage', { value: origLocal, writable: true, configurable: true });
      Object.defineProperty(window, 'sessionStorage', { value: origSession, writable: true, configurable: true });
    }
  });

  // 11. QuotaExceededError handling on setItem
  await runTest('QuotaExceededError handled gracefully during setItem', async () => {
    const origStorage = window.localStorage;

    try {
      Object.defineProperty(window, 'localStorage', {
        value: {
          getItem: () => null,
          setItem: () => {
            throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
          },
          removeItem: () => {},
        },
        writable: true,
        configurable: true,
      });

      const setOk = setParsedStorageItem('localStorage', 'quota_key', sampleSchema, { name: 'Alpha', count: 10 });
      assert.equal(setOk, false, 'setItem must return false on QuotaExceededError');
    } finally {
      Object.defineProperty(window, 'localStorage', { value: origStorage, writable: true, configurable: true });
    }
  });

  // 12. Idempotent storage purge and repeated cleanup
  await runTest('Storage purge and cleanup actions are idempotent with 0 side effects on second run', async () => {
    window.localStorage.setItem('idempotent_purge_key', '{ malformed json: true ');

    // First run: detects malformed JSON and purges key
    const run1 = getParsedStorageItem('localStorage', 'idempotent_purge_key', sampleSchema);
    assert.equal(run1, null);
    assert.equal(window.localStorage.getItem('idempotent_purge_key'), null);

    // Second run: key is already purged, returns null with 0 side effects
    const run2 = getParsedStorageItem('localStorage', 'idempotent_purge_key', sampleSchema);
    assert.equal(run2, null);
    assert.equal(window.localStorage.getItem('idempotent_purge_key'), null);

    // Clear authoritative item twice
    clearAuthoritativeStorageItem('authoritative_key');
    clearAuthoritativeStorageItem('authoritative_key');
    assert.equal(window.localStorage.getItem('authoritative_key'), null);
    assert.equal(window.sessionStorage.getItem('authoritative_key'), null);
  });

  console.log(`\nALL ${passedCount}/${passedCount} BROWSER STORAGE TESTS PASSED.`);
}

main().catch((err) => {
  console.error('Browser Storage test failed:', err);
  process.exit(1);
});
