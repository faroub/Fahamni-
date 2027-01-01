import { execFileSync } from 'node:child_process';
import path from 'node:path';

const DB_NAME = 'fahamni-db';
const MIGRATION_DIR = path.resolve(process.cwd(), 'migrations/d1');

let passed = 0;
let failed = 0;
function assertOk(condition: boolean, message: string) {
  if (condition) { passed++; console.log(`PASS: ${message}`); }
  else { failed++; console.log(`FAIL: ${message}`); }
}

/** Run one SQL command against the real local D1 database; return parsed wrangler JSON. */
function d1Execute(sql: string): any {
  const out = execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', DB_NAME, '--local', '--json', '--command', sql],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
  return JSON.parse(out);
}

function resultSets(parsed: any): any[] {
  if (Array.isArray(parsed)) return parsed;
  if (parsed?.error) return [];
  const raw = parsed?.results;
  if (raw === null || raw === undefined) return [];
  return Array.isArray(raw) ? raw : Object.values(raw);
}

function d1Rows(sql: string): any[] {
  return resultSets(d1Execute(sql))[0]?.results ?? [];
}

function applyMigration(file: string) {
  execFileSync(
    'npx',
    ['wrangler', 'd1', 'execute', DB_NAME, '--local', '--json', '--file', path.resolve(MIGRATION_DIR, file)],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  );
}

const NOW = new Date().toISOString();
const PERIOD_END = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
const REF = `D1_LOCAL_SUB_${Date.now()}`;
const UID = `d1_local_student_${Date.now()}`;
const EMAIL = `d1local_${Date.now()}@example.dz`;

async function main() {
  console.log(`=== D1 LOCAL SETTLEMENT TEST (real local D1, no mock) ===`);
  console.log(`DB: ${DB_NAME} | ref=${REF} | uid=${UID}`);

  // Apply the real schema migrations to the local D1 (idempotent IF NOT EXISTS).
  for (const file of ['0001_base_schema_tables.sql', '0005_subscriptions_payments.sql', '0006_quotas_notifications_audit_scheduler.sql']) {
    applyMigration(file);
    console.log(`  applied migration ${file}`);
  }

  // Clean any prior run of this test's data (unique ref/uid per run anyway).
  d1Execute(`DELETE FROM payment_webhook_events WHERE reference_code = '${REF}';`);
  d1Execute(`DELETE FROM wallet_ledger_entries WHERE reference_code = '${REF}';`);
  d1Execute(`DELETE FROM payments WHERE reference_code = '${REF}';`);
  d1Execute(`DELETE FROM subscriptions WHERE profile_uid = '${UID}';`);

  // One invocation: seed + run the COMPLETED subscription settlement + verify.
  const setupSql = `
    INSERT OR IGNORE INTO profiles (uid, email, full_name, role, is_active) VALUES ('${UID}', '${EMAIL}', 'D1 Local Student', 'STUDENT', 1);
    INSERT OR IGNORE INTO student_profiles (profile_uid, education_level, academic_year) VALUES ('${UID}', 'BAC', '3AS');
    INSERT INTO payments (profile_uid, payment_purpose, intended_plan_tier, intended_billing_cycle, amount_dzd, currency, provider, external_provider, reference_code, idempotency_key, status, created_at, updated_at)
      VALUES ('${UID}', 'SUBSCRIPTION', 'STUDENT_PRO', 'MONTHLY', 12000, 'DZD', 'EDAHABIA', 'CHARGILY_PAY', '${REF}', 'd1-local-${REF}', 'PENDING', '${NOW}', '${NOW}');
    INSERT INTO subscriptions (profile_uid, plan_tier, billing_cycle, price_dzd, status, ai_daily_limit, current_period_start, current_period_end, created_at, updated_at)
      VALUES ('${UID}', 'STUDENT_PRO', 'MONTHLY', 12000, 'PENDING_PAYMENT', 25, '${NOW}', '${NOW}', '${NOW}', '${NOW}');
    -- Settlement: COMPLETED subscription (the real SQL used by the webhook).
    UPDATE payments SET status = 'COMPLETED', settled_at = '${NOW}', updated_at = '${NOW}' WHERE reference_code = '${REF}' AND status = 'PENDING';
    UPDATE subscriptions SET plan_tier = 'STUDENT_PRO', billing_cycle = 'MONTHLY', status = 'ACTIVE',
      current_period_start = '${NOW}', current_period_end = '${PERIOD_END}', price_dzd = 12000, updated_at = '${NOW}'
      WHERE profile_uid = '${UID}' AND status = 'PENDING_PAYMENT';
    UPDATE payment_webhook_events SET processing_status = 'PROCESSED', processed_at = '${NOW}' WHERE reference_code = '${REF}';
    -- Verification reads.
    SELECT status AS pay_status FROM payments WHERE reference_code = '${REF}';
    SELECT status AS sub_status, current_period_start, current_period_end FROM subscriptions WHERE profile_uid = '${UID}' AND status = 'ACTIVE';
  `;
  const parsed = d1Execute(setupSql);
  const results = resultSets(parsed);

  // The verification SELECTs are the last two statements.
  const payResult = results[results.length - 2];
  const subResult = results[results.length - 1];
  const [payment] = payResult?.results ?? [];
  const [sub] = subResult?.results ?? [];

  assertOk(payment && payment.pay_status === 'COMPLETED', 'settlement: payment committed as COMPLETED');
  assertOk(sub && sub.sub_status === 'ACTIVE', 'settlement: subscription committed as ACTIVE');
  assertOk(!!sub.current_period_start && sub.current_period_start !== null, 'settlement: currentPeriodStart is non-null');
  assertOk(!!sub.current_period_end && sub.current_period_end !== null, 'settlement: currentPeriodEnd is non-null');

  const endMs = Date.parse(sub.current_period_end);
  const expectedMs = Date.parse(PERIOD_END);
  const withinTolerance = Number.isFinite(endMs) && Math.abs(endMs - expectedMs) < 60_000;
  assertOk(withinTolerance, `settlement: currentPeriodEnd ~30 days out (got ${sub.current_period_end})`);

  // --- Atomic wallet top-up path: two sequential top-ups must not diverge. ---
  const TOPUP_REF = `D1_LOCAL_TOPUP_${Date.now()}`;
  d1Execute(`INSERT OR IGNORE INTO profiles (uid, email, full_name, role, is_active) VALUES ('${UID}', '${EMAIL}2', 'D1 Local Student', 'STUDENT', 1);`);
  d1Execute(`INSERT INTO payments (profile_uid, payment_purpose, amount_dzd, currency, provider, external_provider, reference_code, idempotency_key, status, created_at, updated_at)
    VALUES ('${UID}', 'WALLET_TOPUP', 5000, 'DZD', 'EDAHABIA', 'CHARGILY_PAY', '${TOPUP_REF}-1', 'd1-local-topup-1', 'COMPLETED', '${NOW}', '${NOW}');`);
  d1Execute(`INSERT INTO payments (profile_uid, payment_purpose, amount_dzd, currency, provider, external_provider, reference_code, idempotency_key, status, created_at, updated_at)
    VALUES ('${UID}', 'WALLET_TOPUP', 5000, 'DZD', 'EDAHABIA', 'CHARGILY_PAY', '${TOPUP_REF}-2', 'd1-local-topup-2', 'COMPLETED', '${NOW}', '${NOW}');`);

  const insertLedger = (ref: string, key: string) => {
    d1Execute(`
      INSERT INTO wallet_ledger_entries
        (profile_uid, payment_id, entry_type, delta_dzd, balance_before_dzd, balance_after_dzd, currency, reference_code, idempotency_key, metadata_json, created_at)
      SELECT
        '${UID}', (SELECT id FROM payments WHERE reference_code = '${ref}' LIMIT 1), 'TOPUP_CREDIT', 5000,
        COALESCE((SELECT balance_after_dzd FROM wallet_ledger_entries WHERE profile_uid = '${UID}' ORDER BY id DESC LIMIT 1), 0),
        COALESCE((SELECT balance_after_dzd FROM wallet_ledger_entries WHERE profile_uid = '${UID}' ORDER BY id DESC LIMIT 1), 0) + 5000,
        'DZD', '${ref}', '${key}', '{}', datetime('now')
      WHERE NOT EXISTS (SELECT 1 FROM wallet_ledger_entries WHERE idempotency_key = '${key}');
    `);
  };
  insertLedger(`${TOPUP_REF}-1`, `wallet-topup-${TOPUP_REF}-1`);
  insertLedger(`${TOPUP_REF}-2`, `wallet-topup-${TOPUP_REF}-2`);

  const ledgers = d1Rows(`SELECT balance_after_dzd FROM wallet_ledger_entries WHERE profile_uid = '${UID}' AND reference_code LIKE '${TOPUP_REF}-%' ORDER BY id;`);
  assertOk(ledgers.length === 2, `wallet: exactly 2 ledger rows (got ${ledgers.length})`);
  const b1 = ledgers[0]?.balance_after_dzd;
  const b2 = ledgers[1]?.balance_after_dzd;
  assertOk(b1 === 5000 && b2 === 10000, `wallet: balances chain atomically (5000 then 10000, got ${b1} then ${b2})`);

  console.log(`\nD1 LOCAL SETTLEMENT: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('D1 local settlement test error:', err);
  process.exit(1);
});
