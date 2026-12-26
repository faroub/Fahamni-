// D1/SQLite migration verifier (Prompt 06). Uses node:sqlite (D1-compatible
// SQLite semantics) on a fresh in-memory database. Does not touch production.
import { DatabaseSync } from 'node:sqlite';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const MIGRATIONS_DIR = path.join(process.cwd(), 'migrations/d1');

async function discoverMigrations(): Promise<string[]> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  if (files.length === 0) throw new Error('No D1 migrations found.');
  return files.map((f) => path.join(MIGRATIONS_DIR, f));
}

function schemaSnapshot(db: DatabaseSync) {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const out: Record<string, { columns: string[]; indexes: string[] }> = {};
  for (const { name } of tables) {
    const cols = db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>;
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name=? AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all(name) as Array<{ name: string }>;
    out[name] = { columns: cols.map((c) => c.name), indexes: indexes.map((i) => i.name) };
  }
  return out;
}

async function applyMigration(db: DatabaseSync, file: string) {
  const sql = await readFile(file, 'utf8');
  // Split on semicolons is unsafe for triggers; execute the whole script.
  db.exec(sql);
}

async function extractSchemaFromDrizzle(file: string): Promise<{ tables: Set<string>; columns: Map<string, Set<string>> }> {
  const src = await readFile(file, 'utf8');
  const tables = new Set<string>();
  const columns = new Map<string, Set<string>>();
  const tableRe = /export const\s+\w+\s*=\s*sqliteTable\(\s*'([^']+)'/g;
  let m: RegExpExecArray | null;
  while ((m = tableRe.exec(src))) {
    const table = m[1];
    tables.add(table);
    const open = src.indexOf('{', m.index);
    if (open === -1) continue;
    let depth = 0;
    let end = -1;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end === -1) continue;
    const body = src.slice(open + 1, end);
    const cols = new Set<string>();
    const colRe = /(\w+):\s*[A-Za-z0-9_]+\(\s*'([^']+)'/g;
    let c: RegExpExecArray | null;
    while ((c = colRe.exec(body))) cols.add(c[2]);
    columns.set(table, cols);
  }
  return { tables, columns };
}

function fail(msg: string): never {
  console.error(`[verify-d1-migrations] FAIL: ${msg}`);
  process.exit(1);
}

async function main() {
  const files = await discoverMigrations();
  console.log(`[verify-d1-migrations] Discovered ${files.length} D1 migration(s): ${files.map((f) => path.basename(f)).join(', ')}`);

  // 1. Fresh apply of all migrations.
  const fresh = new DatabaseSync(':memory:');
  for (const f of files) await applyMigration(fresh, f);
  const freshSchema = schemaSnapshot(fresh);

  // Core tables/columns that must exist after migration.
  const requiredTables = [
    'profiles', 'student_profiles', 'exams', 'exercises', 'documents',
    'subscriptions', 'payments', 'payment_webhook_events', 'learning_activity_events',
    'daily_study_tasks', 'daily_goal_schedules', 'ai_daily_quota_buckets', 'ai_usage_ledger',
  ];
  for (const t of requiredTables) {
    if (!freshSchema[t]) fail(`missing table "${t}" after applying all migrations`);
  }
  if (!freshSchema.learning_activity_events.columns.includes('request_hash')) {
    fail('learning_activity_events.request_hash missing (idempotency fingerprint)');
  }
  const webhookIdx = fresh.prepare('PRAGMA index_list("payment_webhook_events")').all() as Array<{ name: string; unique: number }>;
  let hasUniqueProviderEvent = false;
  for (const idx of webhookIdx) {
    if (!idx.unique) continue;
    const cols = (fresh.prepare(`PRAGMA index_info("${idx.name}")`).all() as Array<{ name: string }>).map((c) => c.name);
    if (cols.length === 2 && cols[0] === 'provider' && cols[1] === 'event_id') hasUniqueProviderEvent = true;
  }
  if (!hasUniqueProviderEvent) fail('payment_webhook_events (provider,event_id) unique index missing');

  // 2. Upgrade path: all but last, then last — must equal the fresh full schema.
  const upgrade = new DatabaseSync(':memory:');
  for (const f of files.slice(0, -1)) await applyMigration(upgrade, f);
  await applyMigration(upgrade, files[files.length - 1]);
  const upgradeSchema = schemaSnapshot(upgrade);
  if (JSON.stringify(upgradeSchema) !== JSON.stringify(freshSchema)) {
    fail('upgrade path (all-but-last + last) schema differs from fresh full apply');
  }

  // 3. Schema drift vs schema.d1.ts.
  const drizzle = await extractSchemaFromDrizzle(path.join(process.cwd(), 'src/db/schema.d1.ts'));
  for (const table of drizzle.tables) {
    if (!freshSchema[table]) fail(`schema.d1.ts table "${table}" missing from migrated database`);
    const actualCols = new Set(freshSchema[table].columns);
    for (const col of drizzle.columns.get(table) ?? []) {
      if (!actualCols.has(col)) fail(`column "${table}.${col}" declared in schema.d1.ts but missing from migrated database`);
    }
  }

  console.log(`[verify-d1-migrations] PASS: ${files.length} migrations apply cleanly, upgrade path matches, schema matches schema.d1.ts (${Object.keys(freshSchema).length} tables).`);
  fresh.close();
  upgrade.close();
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
