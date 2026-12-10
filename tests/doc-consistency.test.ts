import 'dotenv/config';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

async function main() {
  console.log('=== [DOCS] tests/doc-consistency.test.ts ===');

  const rootDir = process.cwd();
  const readmePath = path.join(rootDir, 'README.md');
  const packageJsonPath = path.join(rootDir, 'package.json');
  const runnerPath = path.join(rootDir, 'scripts/run-qa-suite.ts');

  assert.ok(fs.existsSync(readmePath), 'README.md must exist');
  assert.ok(fs.existsSync(packageJsonPath), 'package.json must exist');
  assert.ok(fs.existsSync(runnerPath), 'scripts/run-qa-suite.ts must exist');

  const readmeContent = fs.readFileSync(readmePath, 'utf8');
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  const runnerContent = fs.readFileSync(runnerPath, 'utf8');

  // 1. Verify all npm run commands referenced in README.md exist in package.json scripts
  const npmRunMatches = Array.from(readmeContent.matchAll(/npm\s+run\s+([a-zA-Z0-9:-]+)/g));
  const referencedCommands = Array.from(new Set(npmRunMatches.map((m) => m[1])));

  for (const cmd of referencedCommands) {
    assert.ok(
      cmd in packageJson.scripts,
      `README.md references "npm run ${cmd}" which must exist in package.json scripts`
    );
  }

  // 2. Verify all test tier scripts in package.json use valid suite flags
  const testSuiteScripts = ['test:unit', 'test:api', 'test:e2e', 'test:frontend'];
  const validSuiteKeys = ['unit', 'api', 'e2e', 'frontend', 'browser', 'all'];

  for (const scriptName of testSuiteScripts) {
    assert.ok(scriptName in packageJson.scripts, `package.json must include script "${scriptName}"`);
    const scriptCmd = packageJson.scripts[scriptName] as string;
    const match = scriptCmd.match(/--suite=([a-z0-9]+)/);
    assert.ok(match, `Script "${scriptName}" must include a --suite=<key> flag`);
    assert.ok(validSuiteKeys.includes(match[1]), `Suite key "${match[1]}" in script "${scriptName}" must be a valid suite key`);
  }

  // 3. Verify README.md does not contain hard-coded stale check/file count patterns for test suites
  const staleCountPatterns = [
    /\d+-file QA suite/,
    /\d+ live measured checks/,
    /\d+ files \/ \d+ checks/,
    /\d+\.\d+% statements/,
  ];

  for (const pattern of staleCountPatterns) {
    assert.equal(
      pattern.test(readmeContent),
      false,
      `README.md must not contain stale hard-coded count pattern matching ${pattern}`
    );
  }

  // 4. Verify run-qa-suite.ts ALL_SUITES entries reference existing test files
  const suiteEntryRegex = /\{\s*suite:\s*'(unit|api|e2e|frontend)',\s*file:\s*'([^']+)'\s*\}/g;
  const suiteEntries = Array.from(runnerContent.matchAll(suiteEntryRegex));
  assert.ok(suiteEntries.length >= 15, 'ALL_SUITES must contain configured test suite entries');

  for (const match of suiteEntries) {
    const [, suiteKey, filePath] = match;
    assert.ok(validSuiteKeys.includes(suiteKey), `Suite key "${suiteKey}" must be valid`);
    const absoluteFilePath = path.join(rootDir, filePath);
    assert.ok(
      fs.existsSync(absoluteFilePath),
      `ALL_SUITES entry "${filePath}" must correspond to an existing file on disk`
    );
  }

  console.log('ALL DOCUMENTATION CONSISTENCY CHECKS PASSED.');
}

main().catch((err) => {
  console.error('Documentation consistency test failed:', err);
  process.exit(1);
});
