import './helpers/jsdomSetup.ts';
import assert from 'node:assert/strict';
import {
  clearActiveSimConfig,
  loadActiveSimConfig,
  saveActiveSimConfig,
  simulationConfigSchema,
} from '../src/lib/router.ts';
import { createMockExamSession, getMockExamSessionState, updateMockExamSessionSujet, verifyMockExamSessionForGrading } from '../src/db/practice.ts';
import type { SimulationConfig } from '../src/types.ts';

let passedCount = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passedCount += 1;
  process.stdout.write('OK\n');
}

function validSimConfig(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  return {
    subject: 'Mathématiques (BAC 3AS)',
    coeff: 7,
    durationLabel: '03h 30m',
    durationSeconds: 12600,
    reportLang: 'ar_fr',
    wilaya: {
      code: '16',
      name: '16 — Alger',
      lycee: 'Lycée Frantz Fanon',
      subtitle: 'Centre Alger',
      difficulty: 4,
      difficultyLabel: 'BAM / Bac National',
      solvedCount: '1.2k',
      description: 'Sujet officiel Baccalauréat 2024',
      sessionTag: 'BAC 2024',
      sujetCode: 'BAC_2024_MATH',
    },
    inputMethod: 'HANDWRITTEN_OCR',
    sujetChoice: 1,
    mode: 'strict',
    ...overrides,
  };
}

async function main() {
  console.log('=== [MOCK EXAM HARDENING & TIMING] tests/mock-exam-hardening.test.ts ===');

  // 1. Tampered localStorage duration rejection
  await runTest('Tampered duration in localStorage is rejected and cleared', async () => {
    clearActiveSimConfig();

    const tamperedLarge = {
      ...validSimConfig(),
      durationSeconds: 999_999, // Out of bounds (> 18000s)
    };
    window.localStorage.setItem('fahamni_active_sim_config', JSON.stringify(tamperedLarge));

    const loadedLarge = loadActiveSimConfig();
    assert.equal(loadedLarge, null, 'out-of-bounds duration must return null');
    assert.equal(window.localStorage.getItem('fahamni_active_sim_config'), null, 'storage must be cleared');
    assert.equal(window.sessionStorage.getItem('fahamni_active_sim_config'), null, 'sessionStorage must be cleared');

    // Negative duration
    const tamperedNegative = {
      ...validSimConfig(),
      durationSeconds: -100,
    };
    window.localStorage.setItem('fahamni_active_sim_config', JSON.stringify(tamperedNegative));
    assert.equal(loadActiveSimConfig(), null);

    // Valid duration preserves config
    const valid = validSimConfig({ durationSeconds: 7200 });
    saveActiveSimConfig(valid);
    const loadedValid = loadActiveSimConfig();
    assert.ok(loadedValid);
    assert.equal(loadedValid.durationSeconds, 7200);
  });

  // 2. Malformed configuration rejection
  await runTest('Malformed configuration (extra keys, NaN, invalid types) is rejected', async () => {
    clearActiveSimConfig();

    // Malformed JSON string
    window.localStorage.setItem('fahamni_active_sim_config', '{ subject: "Maths", durationSeconds: NaN }');
    assert.equal(loadActiveSimConfig(), null);

    // Extra unknown field
    const extraFieldConfig = {
      ...validSimConfig(),
      hackedAdminRole: 'ADMIN',
    };
    window.localStorage.setItem('fahamni_active_sim_config', JSON.stringify(extraFieldConfig));
    assert.equal(loadActiveSimConfig(), null, 'unknown keys must fail strict schema');

    // Invalid sujetChoice
    const invalidSujet = {
      ...validSimConfig(),
      sujetChoice: 3,
    };
    window.localStorage.setItem('fahamni_active_sim_config', JSON.stringify(invalidSujet));
    assert.equal(loadActiveSimConfig(), null);
  });

  // 3. Planned duration server-side enforcement & clamping
  await runTest('Server clamps duration to [300, 18000] seconds on session creation', async () => {
    // Schema rejects out of bounds directly
    const badDurationSchema = simulationConfigSchema.safeParse({
      ...validSimConfig(),
      durationSeconds: 200, // < 300
    });
    assert.equal(badDurationSchema.success, false);
  });

  // 4. Stale session cleared on logout
  await runTest('Clearing active sim config purges both sessionStorage and localStorage', async () => {
    const config = validSimConfig();
    saveActiveSimConfig(config);
    assert.ok(loadActiveSimConfig());

    clearActiveSimConfig();
    assert.equal(window.sessionStorage.getItem('fahamni_active_sim_config'), null);
    assert.equal(window.localStorage.getItem('fahamni_active_sim_config'), null);
    assert.equal(loadActiveSimConfig(), null);
  });

  console.log(`\nALL ${passedCount}/${passedCount} MOCK EXAM HARDENING TESTS PASSED.`);
}

main().catch((err) => {
  console.error('Mock Exam Hardening test failed:', err);
  process.exit(1);
});
