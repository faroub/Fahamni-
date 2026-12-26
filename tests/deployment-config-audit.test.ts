// Cloudflare Deployment Configuration Audit Test Suite
// Validates wrangler.toml, env vars, and deployment prerequisites.

import fs from 'fs';
import path from 'path';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`PASS: ${message}`);
  } else {
    failed++;
    console.log(`FAIL: ${message}`);
  }
}

const ROOT = path.resolve(process.cwd());

function main() {
  // 1. wrangler.toml exists
  const wranglerPath = path.join(ROOT, 'wrangler.toml');
  const wranglerExists = fs.existsSync(wranglerPath);
  assert(wranglerExists, 'wrangler.toml exists');

  if (wranglerExists) {
    const wrangler = fs.readFileSync(wranglerPath, 'utf8');

    // 2. D1 binding present
    assert(wrangler.includes('[[d1_databases]]'), 'D1 database binding configured');
    assert(wrangler.includes('binding = "DB"'), 'D1 binding name is DB');

    // 3. R2 binding present
    assert(wrangler.includes('[[r2_buckets]]'), 'R2 bucket binding configured');
    assert(wrangler.includes('binding = "DOCUMENTS"'), 'R2 binding name is DOCUMENTS');

    // 4. Functions directory configured
    assert(fs.existsSync(path.join(ROOT, 'functions')), 'Functions directory present');

    // 5. Build output configured
    assert(wrangler.includes('pages_build_output_dir') && wrangler.includes('"./dist"'), 'Build output is dist');

    // 6. Observability enabled
    assert(wrangler.includes('enabled = true'), 'Observability enabled');

    // 7. CHARGILY_MODE is test (not accidentally live without config)
    assert(wrangler.includes('CHARGILY_MODE = "test"'), 'Chargily mode is test (safe default)');

    // 8. DOCUMENT_STORAGE_MODE is r2
    assert(wrangler.includes('DOCUMENT_STORAGE_MODE = "r2"'), 'Document storage mode is r2');

    // 9. No secrets in wrangler.toml [vars]
    const varsSection = wrangler.match(/\[vars\]([\s\S]*?)(?=\n\[|\n$)/);
    if (varsSection) {
      const vars = varsSection[1];
      // Check no API keys or passwords in vars
      assert(!vars.includes('sk_'), 'No secret keys in [vars]');
      assert(!vars.includes('password'), 'No passwords in [vars]');
      assert(!vars.includes('secret'), 'No secrets in [vars]');
    }

    // 10. database_id is empty (must be filled before deploy)
    assert(!wrangler.includes('database_id = ""'), 'database_id is filled before deploy');
  }

  // 11. _middleware.ts exists
  const middlewarePath = path.join(ROOT, 'functions', '_middleware.ts');
  assert(fs.existsSync(middlewarePath), 'functions/_middleware.ts exists');

  // 12. _shared.ts exists with createD1Db
  const sharedPath = path.join(ROOT, 'functions', 'api', '_shared.ts');
  assert(fs.existsSync(sharedPath), 'functions/api/_shared.ts exists');
  if (fs.existsSync(sharedPath)) {
    const shared = fs.readFileSync(sharedPath, 'utf8');
    assert(shared.includes('export async function createD1Db'), 'createD1Db exported');
    assert(shared.includes('export async function authenticateRequest'), 'authenticateRequest exported');
    assert(shared.includes('verifyFirebaseIdToken'), 'Firebase JWT verification present');
  }

  // 13. firebase-applet-config.json exists
  const firebasePath = path.join(ROOT, 'firebase-applet-config.json');
  assert(fs.existsSync(firebasePath), 'firebase-applet-config.json exists');
  if (fs.existsSync(firebasePath)) {
    const firebase = JSON.parse(fs.readFileSync(firebasePath, 'utf8'));
    assert(firebase.projectId === 'fahamni-15909', 'Firebase projectId is fahamni-15909');
    assert(typeof firebase.apiKey === 'string' && firebase.apiKey.length > 0, 'Firebase apiKey present');
  }

  // 14. .env.example exists
  const envPath = path.join(ROOT, '.env.example');
  assert(fs.existsSync(envPath), '.env.example exists');

  // 15. CI workflow exists
  const ciPath = path.join(ROOT, '.github', 'workflows', 'ci.yml');
  assert(fs.existsSync(ciPath), 'CI workflow exists');

  // 16. No secrets in dist bundle
  const distPath = path.join(ROOT, 'dist');
  if (fs.existsSync(distPath)) {
    const files = fs.readdirSync(distPath, { recursive: true }) as string[];
    const jsFiles = files.filter(f => f.endsWith('.js'));
    let hasSecret = false;
    for (const f of jsFiles) {
      const content = fs.readFileSync(path.join(distPath, f), 'utf8');
      if (content.includes('CHARGILY_API_KEY') || content.includes('CHARGILY_WEBHOOK_SECRET')) {
        hasSecret = true;
        break;
      }
    }
    assert(!hasSecret, 'No Chargily secrets in dist bundle');
  }

  // 17. D1 migrations exist
  const migrationsPath = path.join(ROOT, 'migrations', 'd1');
  assert(fs.existsSync(migrationsPath), 'D1 migrations directory exists');
  if (fs.existsSync(migrationsPath)) {
    const migrations = fs.readdirSync(migrationsPath).filter(f => f.endsWith('.sql'));
    assert(migrations.length >= 6, `D1 migrations present (${migrations.length} files)`);
  }

  // 18. schema.d1.ts exists
  const schemaPath = path.join(ROOT, 'src', 'db', 'schema.d1.ts');
  assert(fs.existsSync(schemaPath), 'D1 schema exists');

  // 19. Cloudflare functions must not implicitly use the Express/Postgres base.
  const functionsDir = path.join(ROOT, 'functions', 'api');
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]
    );
  const functionFiles = fs.existsSync(functionsDir)
    ? walk(functionsDir).filter((file) => /\.(ts|tsx)$/.test(file))
    : [];
  assert(functionFiles.length > 0, 'Cloudflare function modules discovered');
  const violations: string[] = [];
  for (const file of functionFiles) {
    const source = fs.readFileSync(file, 'utf8');
    if (/(?:from\s+|require\(\s*)['"](?:express|\.\.?\/*server\.ts)['"]/.test(source)) {
      violations.push(path.relative(ROOT, file));
    }
  }
  assert(violations.length === 0, `Cloudflare functions do not import Express/server.ts (${violations.length} violations)`);
  const wranglerContents = fs.readFileSync(wranglerPath, 'utf8');
  assert(!wranglerContents.includes('server.ts'), 'wrangler.toml does not target the Express server');
  assert(!/:4000|:3000/.test(wranglerContents), 'wrangler.toml does not proxy to the Express port');

  console.log(`\nDeployment Config Tests: ${passed} passed, ${failed} failed out of ${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main();