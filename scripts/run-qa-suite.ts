import 'dotenv/config';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkPostgresPreflight,
  formatPreflightFailureMessage,
  setupIsolatedQaDatabase,
} from './qa-db-setup.ts';

type SuiteKey = 'unit' | 'api' | 'e2e' | 'frontend' | 'browser' | 'all';

interface SuiteEntry {
  suite: Exclude<SuiteKey, 'all' | 'browser'>;
  file: string;
}

const ALL_SUITES: SuiteEntry[] = [
  { suite: 'unit', file: 'tests/auth-rbac-security.test.ts' },
  { suite: 'unit', file: 'tests/financial-security.test.ts' },
  { suite: 'unit', file: 'tests/payment-security.test.ts' },
  { suite: 'unit', file: 'tests/ai-endpoint-security.test.ts' },
  { suite: 'unit', file: 'tests/ai-quota.test.ts' },
  { suite: 'unit', file: 'tests/db-atomicity.test.ts' },
  { suite: 'unit', file: 'tests/practice-exam-security.test.ts' },
  { suite: 'unit', file: 'tests/tutor-persistence.test.ts' },
  { suite: 'unit', file: 'tests/learning-analytics.test.ts' },
  { suite: 'unit', file: 'tests/document-storage-security.test.ts' },
  { suite: 'unit', file: 'tests/infra-production-security.test.ts' },
  { suite: 'unit', file: 'tests/qa-db-lifecycle.test.ts' },
  { suite: 'unit', file: 'tests/telemetry-security.test.ts' },
  { suite: 'unit', file: 'tests/structured-logger-security.test.ts' },
  { suite: 'unit', file: 'tests/mock-exam-hardening.test.ts' },
  { suite: 'unit', file: 'tests/doc-consistency.test.ts' },
  { suite: 'unit', file: 'tests/chargily-provider-contract.test.ts' },
  { suite: 'unit', file: 'tests/storage-failure-matrix.test.ts' },
  { suite: 'unit', file: 'tests/serverless-security.test.ts' }, // NEW
  { suite: 'unit', file: 'tests/connection-config.unit.test.ts' }, // NEW
  { suite: 'unit', file: 'tests/firebase-config.unit.test.ts' }, // NEW
  { suite: 'unit', file: 'tests/cloudflare-functions-security.test.ts' }, // NEW
  { suite: 'unit', file: 'tests/cloudflare-upload-r2-failure.test.ts' }, // NEW
  { suite: 'unit', file: 'tests/deployment-config-audit.test.ts' }, // NEW
  { suite: 'api', file: 'tests/api-routes-integration.test.ts' },
  { suite: 'e2e', file: 'tests/e2e-critical-workflows.test.ts' },
  { suite: 'frontend', file: 'tests/frontend-audit-verification.test.ts' },
  { suite: 'frontend', file: 'tests/frontend-components.test.ts' },
  { suite: 'frontend', file: 'tests/frontend-routing.test.ts' },
  { suite: 'frontend', file: 'tests/browser-storage.test.ts' },
];

interface FileReport {
  suite: string;
  file: string;
  passed: boolean;
  exitCode: number | null;
  durationMs: number;
  assertionsPassed: number;
  assertionsFailed: number;
}

function parseArgs(): { suite: SuiteKey; coverage: boolean; skipDbSetup: boolean } {
  const args = process.argv.slice(2);
  let suite: SuiteKey = 'all';
  let coverage = false;
  let skipDbSetup = false;

  for (const arg of args) {
    if (arg.startsWith('--suite=')) {
      const val = arg.slice('--suite='.length).trim().toLowerCase();
      if (val === 'unit' || val === 'api' || val === 'e2e' || val === 'frontend' || val === 'browser' || val === 'all') {
        suite = val;
      } else {
        throw new Error(`Unsupported --suite value "${val}". Expected unit|api|e2e|frontend|browser|all.`);
      }
    } else if (arg === '--coverage') {
      coverage = true;
    } else if (arg === '--skip-db-setup') {
      skipDbSetup = true;
    }
  }
  return { suite, coverage, skipDbSetup };
}

function countOutputCases(stdout: string, stderr: string): { passed: number; failed: number } {
  const combined = `${stdout}\n${stderr}`;
  let passed = 0;
  let failed = 0;

  for (const line of combined.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (
      /^PASS(?::\s+|\s+\[|\s+\|\s+)/.test(trimmed) ||
      /^✅\s+/.test(trimmed) ||
      /\s+\.\.\.\s+OK$/.test(trimmed)
    ) {
      passed += 1;
    } else if (/^FAIL(?::\s+|\s+\[|\s+\|\s+)/.test(trimmed) || /^❌\s+/.test(trimmed)) {
      failed += 1;
    }
  }
  return { passed, failed };
}

async function main() {
  const { suite, coverage, skipDbSetup } = parseArgs();

  const targetTestDb =
    (process.env.SQL_DB_NAME_TEST || '').trim() ||
    ((process.env.SQL_DB_NAME || '').trim().endsWith('_test')
      ? process.env.SQL_DB_NAME!.trim()
      : 'fahamni_test');

  if (!targetTestDb.endsWith('_test')) {
    console.error(
      formatPreflightFailureMessage({
        ok: false,
        host: process.env.SQL_HOST || '127.0.0.1',
        port: 5432,
        user: process.env.SQL_USER || 'postgres',
        database: targetTestDb,
        errorType: 'NON_TEST_DB',
      })
    );
    process.exit(1);
  }

  if (suite === 'browser') {
    console.log('[qa-runner] Delegating to suite="browser" Playwright E2E suite...');
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/run-browser-e2e.ts'], {
      cwd: process.cwd(),
      stdio: 'inherit',
      env: process.env,
    });
    process.exit(result.status ?? 0);
  }

  const selected = ALL_SUITES.filter((entry) => suite === 'all' || entry.suite === suite);

  if (suite === 'frontend') {
    console.log(
      `[qa-runner] Running suite="frontend" (${selected.length} test files) in-memory (no PostgreSQL required)...`
    );
  } else {
    console.log(
      `[qa-runner] Running suite="${suite}" (${selected.length} test files) on isolated DB="${targetTestDb}"${coverage ? ' with c8 V8 coverage' : ''}...`
    );

    if (!skipDbSetup) {
      const preflight = await checkPostgresPreflight(targetTestDb);
      if (!preflight.ok) {
        console.error(formatPreflightFailureMessage(preflight));
        process.exit(1);
      }

      process.env.SQL_DB_NAME = targetTestDb;
      await setupIsolatedQaDatabase();
    }
  }

  const docRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fahamni-qa-suite-docs-'));
  const v8CoverageDir = coverage
    ? fs.mkdtempSync(path.join(os.tmpdir(), 'fahamni-v8-cov-'))
    : null;

  const reports: FileReport[] = [];
  let hasFailures = false;

  try {
    for (const entry of selected) {
      const started = Date.now();
      console.log(`\n=== [${entry.suite.toUpperCase()}] ${entry.file} ===`);

      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: 'test',
        SQL_HOST: process.env.SQL_HOST || '127.0.0.1',
        SQL_USER: process.env.SQL_USER || 'postgres',
        SQL_PASSWORD: process.env.SQL_PASSWORD || 'postgres_test_password',
        SQL_ADMIN_USER: process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres',
        SQL_ADMIN_PASSWORD:
          process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD || 'postgres_test_password',
        SQL_DB_NAME: targetTestDb,
        SCHEDULER_ENABLED: 'false',
        DOCUMENT_STORAGE_ROOT: docRoot,
        GEMINI_API_KEY: process.env.GEMINI_API_KEY || 'qa-mock-gemini-key',
      };
      if (v8CoverageDir) {
        childEnv.NODE_V8_COVERAGE = v8CoverageDir;
      }

      const res = spawnSync(process.execPath, ['--import', 'tsx', entry.file], {
        cwd: process.cwd(),
        env: childEnv,
        encoding: 'utf8',
        maxBuffer: 25 * 1024 * 1024,
      });

      if (res.stdout) process.stdout.write(res.stdout);
      if (res.stderr) process.stderr.write(res.stderr);

      const durationMs = Date.now() - started;
      const counts = countOutputCases(res.stdout || '', res.stderr || '');
      const ok = res.status === 0 && counts.failed === 0;
      if (!ok) hasFailures = true;

      reports.push({
        suite: entry.suite,
        file: entry.file,
        passed: ok,
        exitCode: res.status,
        durationMs,
        assertionsPassed: counts.passed,
        assertionsFailed: ok ? counts.failed : Math.max(1, counts.failed),
      });
    }

    const totalPassedCases = reports.reduce((acc, r) => acc + r.assertionsPassed, 0);
    const totalFailedCases = reports.reduce((acc, r) => acc + r.assertionsFailed, 0);
    const totalFilesPassed = reports.filter((r) => r.passed).length;
    const totalDurationMs = reports.reduce((acc, r) => acc + r.durationMs, 0);

    console.log('\n============================================================');
    console.log(
      `[qa-runner] SUMMARY: ${totalFilesPassed}/${reports.length} files passed | ${totalPassedCases} checks passed, ${totalFailedCases} failed | ${(totalDurationMs / 1000).toFixed(2)}s`
    );
    for (const r of reports) {
      console.log(
        `  ${r.passed ? 'PASS' : 'FAIL'}  ${r.file} (${r.assertionsPassed} checks, ${(r.durationMs / 1000).toFixed(2)}s)`
      );
    }

    let commitSha = 'HEAD';
    try {
      commitSha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: process.cwd(),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      // Fallback if git is uninitialized or absent
    }

    const reportDir = path.resolve(process.cwd(), 'coverage');
    fs.mkdirSync(reportDir, { recursive: true });
    const nowIso = new Date().toISOString();
    fs.writeFileSync(
      path.join(reportDir, 'qa-report.json'),
      JSON.stringify(
        {
          lastVerifiedAt: nowIso,
          commitSha,
          generatedAt: nowIso,
          suite,
          database: targetTestDb,
          filesTotal: reports.length,
          filesPassed: totalFilesPassed,
          checksPassed: totalPassedCases,
          checksFailed: totalFailedCases,
          totalDurationMs,
          reports,
        },
        null,
        2
      )
    );

    if (v8CoverageDir) {
      console.log('\n[qa-runner] Generating c8 coverage reports (text, json-summary, lcov)...');
      execFileSync(
        'npx',
        [
          'c8',
          'report',
          '--temp-directory',
          v8CoverageDir,
          '--include',
          'server.ts',
          '--include',
          'src/**/*.ts',
          '--include',
          'src/**/*.tsx',
          '--exclude',
          'src/**/*.d.ts',
          '--exclude',
          'src/main.tsx',
          '--reporter',
          'text',
          '--reporter',
          'json-summary',
          '--reporter',
          'lcov',
          '--report-dir',
          reportDir,
        ],
        { cwd: process.cwd(), stdio: 'inherit' }
      );
    }

    if (hasFailures) {
      process.exitCode = 1;
    }
  } finally {
    fs.rmSync(docRoot, { recursive: true, force: true });
    if (v8CoverageDir) {
      fs.rmSync(v8CoverageDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('[qa-runner] Fatal error:', err);
  process.exit(1);
});
