import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

const MIGRATION_FILES = [
  'migrations/0004_atomic_db_invariants.sql',
  'migrations/0005_identity_rbac_hardening.sql',
  'migrations/0006_practice_exam_grading_security.sql',
  'migrations/0007_tutor_conversation_performance.sql',
  'migrations/0008_learning_analytics_source_of_truth.sql',
  'migrations/0009_infra_scheduler_leases.sql',
];

function resolveIsolatedTestDbName(): string {
  const fromEnv = (process.env.SQL_DB_NAME || '').trim();
  const explicitTest = (process.env.SQL_DB_NAME_TEST || '').trim();
  const candidate = explicitTest || (fromEnv.endsWith('_test') ? fromEnv : 'fahamni_test');

  if (!/^[a-zA-Z0-9_]+$/.test(candidate) || !candidate.endsWith('_test')) {
    throw new Error(
      `Refusing QA DB setup: test database name "${candidate}" must be alphanumeric/underscore and end with "_test".`
    );
  }
  return candidate;
}

function createPgPool(database: string, useAdminCreds: boolean): Pool {
  const sqlHost = (process.env.SQL_HOST || '127.0.0.1').trim();
  const isUnixSocketHost = sqlHost.startsWith('/');
  const rawSsl = (process.env.SQL_SSL || 'disable').trim().toLowerCase();
  const useSsl = !isUnixSocketHost && (rawSsl === 'require' || rawSsl === 'true');

  const user = useAdminCreds
    ? (process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres').trim()
    : (process.env.SQL_USER || 'postgres').trim();
  const password = useAdminCreds
    ? (process.env.SQL_ADMIN_PASSWORD ?? process.env.SQL_PASSWORD ?? '')
    : (process.env.SQL_PASSWORD ?? '');

  return new Pool({
    host: sqlHost,
    user,
    password,
    database,
    max: 3,
    connectionTimeoutMillis: 10_000,
    ...(useSsl ? { ssl: { rejectUnauthorized: true } } : {}),
  });
}

async function ensureIsolatedDatabaseExists(testDbName: string): Promise<void> {
  const maintenanceDb = (process.env.SQL_MAINTENANCE_DB || 'postgres').trim();
  const appUser = (process.env.SQL_USER || '').trim();

  // First try connecting directly to target test DB (e.g. CI container pre-creates POSTGRES_DB=fahamni_test)
  const directPool = createPgPool(testDbName, false);
  let targetExists = false;
  try {
    await directPool.query('SELECT 1');
    targetExists = true;
  } catch {
    targetExists = false;
  } finally {
    await directPool.end().catch(() => undefined);
  }

  if (!targetExists) {
    const adminPool = createPgPool(maintenanceDb, true);
    try {
      const existing = await adminPool.query(
        'SELECT 1 FROM pg_database WHERE datname = $1 LIMIT 1',
        [testDbName]
      );
      if (existing.rowCount === 0) {
        await adminPool.query(`CREATE DATABASE "${testDbName}"`);
        console.log(`[qa-db-setup] Created isolated database "${testDbName}".`);
      }
    } finally {
      await adminPool.end().catch(() => undefined);
    }
  }

  // Ensure appUser has schema/table privileges if an admin user differs from appUser
  const adminUser = (process.env.SQL_ADMIN_USER || appUser).trim();
  if (appUser && /^[a-zA-Z0-9_]+$/.test(appUser) && adminUser !== appUser) {
    const grantPool = createPgPool(testDbName, true);
    try {
      await grantPool.query(`GRANT ALL PRIVILEGES ON DATABASE "${testDbName}" TO "${appUser}"`);
      await grantPool.query(`GRANT ALL ON SCHEMA public TO "${appUser}"`);
      await grantPool.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO "${appUser}"`);
      await grantPool.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO "${appUser}"`);
      await grantPool.query(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO "${appUser}"`
      );
      await grantPool.query(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO "${appUser}"`
      );
    } finally {
      await grantPool.end().catch(() => undefined);
    }
  }
}

function pushDrizzleSchema(testDbName: string): void {
  console.log(`[qa-db-setup] Pushing Drizzle schema to "${testDbName}"...`);
  execFileSync('npx', ['drizzle-kit', 'push', '--force', '--config=src/db/drizzle.config.ts'], {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: {
      ...process.env,
      SQL_DB_NAME: testDbName,
      SQL_ADMIN_USER: process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres',
      SQL_ADMIN_PASSWORD: process.env.SQL_ADMIN_PASSWORD ?? process.env.SQL_PASSWORD ?? '',
    },
  });
}

async function applySqlMigrations(testDbName: string): Promise<void> {
  const useAdmin = Boolean(process.env.SQL_ADMIN_USER);
  const pool = createPgPool(testDbName, useAdmin);
  try {
    for (const relPath of MIGRATION_FILES) {
      const fullPath = path.resolve(process.cwd(), relPath);
      if (!fs.existsSync(fullPath)) {
        throw new Error(`Missing migration file: ${relPath}`);
      }
      const sqlText = fs.readFileSync(fullPath, 'utf8');
      await pool.query(sqlText);
      console.log(`[qa-db-setup] Applied ${relPath} cleanly.`);
    }

    // Re-grant privileges on any newly created migration tables if adminUser != appUser
    const appUser = (process.env.SQL_USER || '').trim();
    const adminUser = (process.env.SQL_ADMIN_USER || appUser).trim();
    if (appUser && /^[a-zA-Z0-9_]+$/.test(appUser) && adminUser !== appUser) {
      await pool.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO "${appUser}"`);
      await pool.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO "${appUser}"`);
    }
  } finally {
    await pool.end();
  }
}

async function seedDeterministicTaxonomy(testDbName: string): Promise<void> {
  const pool = createPgPool(testDbName, false);
  try {
    await pool.query('BEGIN');

    // Clean leftover synthetic QA profiles/test artifacts so every run starts deterministically
    await pool.query(`
      DELETE FROM wallet_ledger_entries
      WHERE profile_uid IN (
        SELECT uid FROM profiles
        WHERE email LIKE '%.test' OR email LIKE '%.local' OR email LIKE 'qa-%'
      );
    `);
    await pool.query(`
      DELETE FROM profiles
      WHERE email LIKE '%.test' OR email LIKE '%.local' OR email LIKE 'qa-%';
    `);

    // 1. Education levels
    const levelSeeds = [
      { code: 'BEM', name: 'Middle School (BEM)', arabic: 'التعليم المتوسط — البيام', sort: 1 },
      { code: 'BAC', name: 'Secondary (BAC)', arabic: 'التعليم الثانوي — البكالوريا', sort: 2 },
      { code: 'UNIVERSITY', name: 'University (LMD)', arabic: 'التعليم الجامعي', sort: 3 },
    ];
    for (const lvl of levelSeeds) {
      await pool.query(
        `INSERT INTO education_levels (code, name, arabic_name, sort_order)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (code) DO NOTHING`,
        [lvl.code, lvl.name, lvl.arabic, lvl.sort]
      );
    }

    const levelsRes = await pool.query(`SELECT id, code FROM education_levels`);
    const levelIdByCode = new Map<string, number>();
    for (const row of levelsRes.rows as Array<{ id: number; code: string }>) {
      levelIdByCode.set(row.code, row.id);
    }

    // 2. Academic years
    const yearSeeds = [
      { level: 'BEM', code: '4AM', label: '4ème Année Moyenne', sort: 1 },
      { level: 'BAC', code: '3AS', label: '3ème Année Secondaire', sort: 2 },
      { level: 'UNIVERSITY', code: 'L1', label: 'Licence 1 (LMD)', sort: 3 },
    ];
    for (const yr of yearSeeds) {
      const levelId = levelIdByCode.get(yr.level);
      if (!levelId) continue;
      await pool.query(
        `INSERT INTO academic_years (level_id, code, label, sort_order)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (level_id, code) DO NOTHING`,
        [levelId, yr.code, yr.label, yr.sort]
      );
    }

    // 3. Branches
    const branchSeeds = [
      {
        level: 'BAC',
        code: 'BAC_SE',
        name: 'Sciences Expérimentales',
        arabic: 'علوم تجريبية',
      },
      {
        level: 'BAC',
        code: 'BAC_MATH',
        name: 'Mathématiques',
        arabic: 'رياضيات',
      },
      {
        level: 'BEM',
        code: 'BEM_TC',
        name: 'Tronc Commun BEM',
        arabic: 'جذع مشترك متوسط',
      },
      {
        level: 'UNIVERSITY',
        code: 'UNIV_MI',
        name: 'Mathématiques & Informatique (MI)',
        arabic: 'رياضيات وإعلام آلي',
      },
    ];
    for (const br of branchSeeds) {
      const levelId = levelIdByCode.get(br.level);
      if (!levelId) continue;
      await pool.query(
        `INSERT INTO branches (level_id, code, name, arabic_name)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (code) DO NOTHING`,
        [levelId, br.code, br.name, br.arabic]
      );
    }

    const branchRes = await pool.query(`SELECT id, code FROM branches`);
    const branchIdByCode = new Map<string, number>();
    for (const row of branchRes.rows as Array<{ id: number; code: string }>) {
      branchIdByCode.set(row.code, row.id);
    }

    // 4. Subjects
    const subjectSeeds = [
      {
        code: 'MATH',
        name: 'Mathématiques',
        arabic: 'الرياضيات',
        branchCode: 'BAC_MATH',
        coeff: 7,
        token: 'primary',
      },
      {
        code: 'PHY',
        name: 'Physique - Chimie',
        arabic: 'العلوم الفيزيائية',
        branchCode: 'BAC_SE',
        coeff: 5,
        token: 'tertiary',
      },
      {
        code: 'SNV',
        name: 'Sciences de la Nature et de la Vie',
        arabic: 'علوم الطبيعة والحياة',
        branchCode: 'BAC_SE',
        coeff: 6,
        token: 'secondary',
      },
    ];
    for (const sub of subjectSeeds) {
      await pool.query(
        `INSERT INTO subjects (code, name, arabic_name, branch_id, coefficient, color_token)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (code) DO NOTHING`,
        [
          sub.code,
          sub.name,
          sub.arabic,
          branchIdByCode.get(sub.branchCode) ?? null,
          sub.coeff,
          sub.token,
        ]
      );
    }

    const subjRes = await pool.query(`SELECT id, code FROM subjects`);
    const subjectIdByCode = new Map<string, number>();
    for (const row of subjRes.rows as Array<{ id: number; code: string }>) {
      subjectIdByCode.set(row.code, row.id);
    }

    // 5. Universities
    await pool.query(
      `INSERT INTO universities (code, name, arabic_name, wilaya, city)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (code) DO NOTHING`,
      [
        'USTHB',
        'Université des Sciences et de la Technologie Houari Boumediene',
        'جامعة هواري بومدين للعلوم والتكنولوجيا',
        '16 — Alger',
        'Bab Ezzouar',
      ]
    );

    // 6. Baseline published course + lesson for learning & practice regression suites
    const mathId = subjectIdByCode.get('MATH') ?? null;
    const bacId = levelIdByCode.get('BAC') ?? null;
    const mathBranchId = branchIdByCode.get('BAC_MATH') ?? null;

    await pool.query(
      `INSERT INTO courses (slug, subject_id, branch_id, level_id, title, arabic_title, description, estimated_minutes, sort_order, is_published)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 45, 1, true)
       ON CONFLICT (slug) DO NOTHING`,
      [
        'qa-baseline-bac-suites',
        mathId,
        mathBranchId,
        bacId,
        'Suites Numériques & Récurrence (BAC 3AS)',
        'المتتاليات العددية والبرهان بالتراجع',
        'Cours de référence pour la préparation du Baccalauréat Mathématiques et Sciences Expérimentales.',
      ]
    );

    const courseRes = await pool.query(
      `SELECT id FROM courses WHERE slug = 'qa-baseline-bac-suites' LIMIT 1`
    );
    const baselineCourseId = courseRes.rows[0]?.id as number | undefined;

    if (baselineCourseId) {
      const existingLessons = await pool.query(
        `SELECT id FROM lessons WHERE course_id = $1 LIMIT 1`,
        [baselineCourseId]
      );
      if (existingLessons.rowCount === 0) {
        await pool.query(
          `INSERT INTO lessons (course_id, title, arabic_title, content_markdown, key_formulas_json, estimated_minutes, sort_order, is_published)
           VALUES ($1, $2, $3, $4, $5::jsonb, 20, 1, true)`,
          [
            baselineCourseId,
            'Monotonie et Convergence des Suites',
            'رتابة وتقارب المتتاليات',
            'Une suite croissante et majorée converge vers une limite finie L.',
            JSON.stringify(['u_{n+1} - u_n \\ge 0', '\\lim_{n \\to +\\infty} u_n = L']),
          ]
        );
      }
    }

    await pool.query('COMMIT');
    console.log(`[qa-db-setup] Seeded deterministic academic taxonomy in "${testDbName}".`);
  } catch (err) {
    await pool.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await pool.end();
  }
}

export async function setupIsolatedQaDatabase(): Promise<string> {
  const testDbName = resolveIsolatedTestDbName();
  await ensureIsolatedDatabaseExists(testDbName);
  pushDrizzleSchema(testDbName);
  await applySqlMigrations(testDbName);
  await seedDeterministicTaxonomy(testDbName);
  return testDbName;
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirect) {
  setupIsolatedQaDatabase()
    .then((dbName) => {
      console.log(`[qa-db-setup] Isolated test database "${dbName}" is ready.`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('[qa-db-setup] Failed to initialize isolated test database:', err);
      process.exit(1);
    });
}
