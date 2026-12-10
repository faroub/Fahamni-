import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Pool } from 'pg';
import { runDatabaseMigrations } from './migrate.ts';
import { ingestExamDocumentsFromManifest } from './ingest-exam-docs.ts';

export const QA_DB_SETUP_ADVISORY_LOCK_ID = 887463201;

/**
 * Slugs of the exams that make up the deterministic archive fixture.
 */
export const DETERMINISTIC_EXAM_SLUGS = [
  'qa-bac-math-suites-2024',
  'qa-bac-se-physique-2023',
  'qa-bem-math-2023',
] as const;

export function parseSqlHostAndPort(rawHost: string, defaultPort = 5432): { host: string; port: number } {
  const hostTrimmed = rawHost.trim();
  if (process.env.SQL_PORT) {
    const p = Number(process.env.SQL_PORT);
    if (Number.isInteger(p) && p > 0) return { host: hostTrimmed, port: p };
  }
  if (!hostTrimmed.startsWith('/') && hostTrimmed.includes(':')) {
    const parts = hostTrimmed.split(':');
    const p = Number(parts[parts.length - 1]);
    if (Number.isInteger(p) && p > 0) {
      return { host: parts.slice(0, -1).join(':'), port: p };
    }
  }
  return { host: hostTrimmed, port: defaultPort };
}

export function ensureQaEnvironmentDefaults(): string {
  const currentNodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase();
  if (currentNodeEnv !== 'production') {
    process.env.NODE_ENV = 'test';
    process.env.SQL_HOST = process.env.SQL_HOST || '127.0.0.1';
    process.env.SQL_USER = process.env.SQL_USER || 'postgres';
    process.env.SQL_PASSWORD = process.env.SQL_PASSWORD || 'postgres_test_password';
    process.env.SQL_ADMIN_USER = process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres';
    process.env.SQL_ADMIN_PASSWORD =
      process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD || 'postgres_test_password';
    process.env.SQL_DB_NAME = process.env.SQL_DB_NAME || process.env.SQL_DB_NAME_TEST || 'fahamni_test';
    process.env.SCHEDULER_ENABLED = 'false';
  }
  const explicitTest = (process.env.SQL_DB_NAME_TEST || '').trim();
  const fromEnv = (process.env.SQL_DB_NAME || '').trim();
  return explicitTest || fromEnv || 'fahamni_test';
}

export async function initializeQaEnvironmentAndPreflight(): Promise<string> {
  const targetTestDb = ensureQaEnvironmentDefaults();
  const preflight = await checkPostgresPreflight(targetTestDb);
  if (!preflight.ok) {
    console.error(formatPreflightFailureMessage(preflight));
    process.exit(1);
  }
  return targetTestDb;
}

export function resolveIsolatedTestDbName(): string {
  const candidate = ensureQaEnvironmentDefaults();

  if (!/^[a-zA-Z0-9_]+$/.test(candidate) || !candidate.endsWith('_test')) {
    throw new Error(
      `Refusing QA DB setup: test database name "${candidate}" must be alphanumeric/underscore and end with "_test".`
    );
  }
  return candidate;
}

export function createPgPool(database: string, useAdminCreds: boolean): Pool {
  const rawHost = (process.env.SQL_HOST || '127.0.0.1').trim();
  const { host, port } = parseSqlHostAndPort(rawHost);
  const isUnixSocketHost = host.startsWith('/');
  const rawSsl = (process.env.SQL_SSL || 'disable').trim().toLowerCase();
  const useSsl = !isUnixSocketHost && (rawSsl === 'require' || rawSsl === 'true');

  const user = useAdminCreds
    ? (process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres').trim()
    : (process.env.SQL_USER || 'postgres').trim();
  const password = useAdminCreds
    ? (process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD || 'postgres_test_password').trim()
    : (process.env.SQL_PASSWORD || 'postgres_test_password').trim();

  return new Pool({
    host,
    port,
    user,
    password,
    database,
    max: 3,
    connectionTimeoutMillis: 10_000,
    ...(useSsl ? { ssl: { rejectUnauthorized: true } } : {}),
  });
}

export interface PostgresPreflightResult {
  ok: boolean;
  host: string;
  port: number;
  user: string;
  database: string;
  errorType?: 'ECONNREFUSED' | 'AUTH_FAILED' | 'NON_TEST_DB' | 'UNKNOWN';
  message?: string;
}

async function attemptPostgresPreflightOnce(targetTestDb: string): Promise<PostgresPreflightResult> {
  const rawHost = (process.env.SQL_HOST || '127.0.0.1').trim();
  const { host, port } = parseSqlHostAndPort(rawHost);
  const user = (process.env.SQL_USER || 'postgres').trim();

  if (!targetTestDb.endsWith('_test')) {
    return {
      ok: false,
      host,
      port,
      user,
      database: targetTestDb,
      errorType: 'NON_TEST_DB',
      message: `Database name "${targetTestDb}" does not end with "_test".`,
    };
  }

  const maintenanceDb = (process.env.SQL_MAINTENANCE_DB || 'postgres').trim();
  const testPool = createPgPool(targetTestDb, false);
  try {
    await testPool.query('SELECT 1');
    return { ok: true, host, port, user, database: targetTestDb };
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const errCode = (err as { code?: string })?.code;

    if (errCode === 'ECONNREFUSED' || errCode === 'ENOTFOUND' || errMsg.includes('ECONNREFUSED')) {
      return {
        ok: false,
        host,
        port,
        user,
        database: targetTestDb,
        errorType: 'ECONNREFUSED',
        message: `Connection refused at ${host}:${port}`,
      };
    }

    if (errCode === '28P01' || errMsg.includes('password authentication failed')) {
      return {
        ok: false,
        host,
        port,
        user,
        database: targetTestDb,
        errorType: 'AUTH_FAILED',
        message: errMsg,
      };
    }

    const adminPool = createPgPool(maintenanceDb, true);
    try {
      await adminPool.query('SELECT 1');
      return { ok: true, host, port, user, database: targetTestDb };
    } catch (maintErr: unknown) {
      const maintMsg = maintErr instanceof Error ? maintErr.message : String(maintErr);
      const maintCode = (maintErr as { code?: string })?.code;

      if (maintCode === 'ECONNREFUSED' || maintCode === 'ENOTFOUND' || maintMsg.includes('ECONNREFUSED')) {
        return {
          ok: false,
          host,
          port,
          user,
          database: targetTestDb,
          errorType: 'ECONNREFUSED',
          message: `Connection refused at ${host}:${port}`,
        };
      }
      if (maintCode === '28P01' || maintMsg.includes('password authentication failed')) {
        return {
          ok: false,
          host,
          port,
          user,
          database: targetTestDb,
          errorType: 'AUTH_FAILED',
          message: maintMsg,
        };
      }
      return {
        ok: false,
        host,
        port,
        user,
        database: targetTestDb,
        errorType: 'UNKNOWN',
        message: maintMsg,
      };
    } finally {
      await adminPool.end().catch(() => undefined);
    }
  } finally {
    await testPool.end().catch(() => undefined);
  }
}

export async function checkPostgresPreflight(
  targetTestDb: string,
  options?: { retries?: number; delayMs?: number }
): Promise<PostgresPreflightResult> {
  const retries = options?.retries ?? 5;
  const delayMs = options?.delayMs ?? 1000;

  if (!targetTestDb.endsWith('_test')) {
    return attemptPostgresPreflightOnce(targetTestDb);
  }

  let attempt = 0;
  let lastResult: PostgresPreflightResult = {
    ok: false,
    host: '127.0.0.1',
    port: 5432,
    user: 'postgres',
    database: targetTestDb,
  };

  while (attempt < retries) {
    attempt += 1;
    lastResult = await attemptPostgresPreflightOnce(targetTestDb);
    if (lastResult.ok || lastResult.errorType === 'NON_TEST_DB') {
      return lastResult;
    }
    if (attempt < retries) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  return lastResult;
}

export function formatPreflightFailureMessage(preflight: PostgresPreflightResult): string {
  if (preflight.errorType === 'NON_TEST_DB') {
    return `
================================================================================
[FAHAMNI QA SUITE] Refusing Non-Test Database
================================================================================

Target database "${preflight.database}" does NOT end with "_test".
To prevent accidental mutation or data loss in development/production databases,
the QA test suite ONLY executes against database names ending in "_test".

How to fix:
  Set SQL_DB_NAME_TEST or SQL_DB_NAME to a test database name (e.g. "fahamni_test").
================================================================================
`;
  }

  if (preflight.errorType === 'AUTH_FAILED') {
    return `
================================================================================
[FAHAMNI QA SUITE] PostgreSQL Authentication Failed
================================================================================

Unable to authenticate to PostgreSQL instance:
  Host:      ${preflight.host}:${preflight.port}
  User:      ${preflight.user}
  Target DB: ${preflight.database}
  Error:     ${preflight.message || 'Authentication failed'}

How to fix:
  Verify your PostgreSQL credentials in .env or environment variables:
    SQL_HOST=${preflight.host}
    SQL_PORT=${preflight.port}
    SQL_USER=${preflight.user}
    SQL_PASSWORD=your_password
================================================================================
`;
  }

  return `
================================================================================
[FAHAMNI QA SUITE] PostgreSQL Test Database Connection Failed
================================================================================

Unable to connect to PostgreSQL test instance:
  Host:      ${preflight.host}:${preflight.port}
  Target DB: ${preflight.database} (verified ends with _test)
  Error:     ${preflight.message || 'Connection refused'}

--------------------------------------------------------------------------------
Copy-Ready Instructions to Start the PostgreSQL Test Instance:
--------------------------------------------------------------------------------

Option 1: Using Docker NPM Script (Quickest)
  npm run test:db:start

Option 2: Using Docker CLI Directly
  docker run -d --name fahamni_test_db -p 5432:5432 -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres_test_password -e POSTGRES_DB=fahamni_test postgres:16-alpine

Option 3: Using Local PostgreSQL Service (Linux / macOS)
  sudo service postgresql start
  # or
  brew services start postgresql@16

After starting PostgreSQL, re-run:
  npm test
================================================================================
`;
}

async function ensureIsolatedDatabaseExists(testDbName: string): Promise<void> {
  const maintenanceDb = (process.env.SQL_MAINTENANCE_DB || 'postgres').trim();
  const appUser = (process.env.SQL_USER || '').trim();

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
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      SQL_HOST: process.env.SQL_HOST || '127.0.0.1',
      SQL_DB_NAME: testDbName,
      SQL_USER: process.env.SQL_USER || 'postgres',
      SQL_PASSWORD: process.env.SQL_PASSWORD || 'postgres_test_password',
      SQL_ADMIN_USER: process.env.SQL_ADMIN_USER || process.env.SQL_USER || 'postgres',
      SQL_ADMIN_PASSWORD: process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD || 'postgres_test_password',
    },
  });
}

async function applySqlMigrations(testDbName: string): Promise<void> {
  await runDatabaseMigrations({
    database: testDbName,
    reapplyIdempotentSql: true,
  });
}

async function seedDeterministicTaxonomy(testDbName: string): Promise<void> {
  const pool = createPgPool(testDbName, false);
  try {
    await pool.query('BEGIN');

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
    await pool.query(`DELETE FROM api_rate_limit_buckets;`);

    await pool.query(
      `DELETE FROM favorites
       WHERE item_type = 'EXAM'
         AND item_id IN (
           SELECT id FROM exams
           WHERE slug LIKE 'qa-%'
         );`
    );
    await pool.query(
      `DELETE FROM exams WHERE slug LIKE 'qa-%';`
    );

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

    const bemId = levelIdByCode.get('BEM') ?? null;
    const bacMathBranchId = branchIdByCode.get('BAC_MATH') ?? null;
    const bacSeBranchId = branchIdByCode.get('BAC_SE') ?? null;
    const bemTcBranchId = branchIdByCode.get('BEM_TC') ?? null;
    const mathSubjectId = subjectIdByCode.get('MATH') ?? null;
    const phySubjectId = subjectIdByCode.get('PHY') ?? null;

    const examSeeds = [
      {
        slug: 'qa-bac-math-suites-2024',
        title: 'Suites Numériques & Récurrence — Bac Mathématiques 2024',
        arabicTitle: 'المتتاليات العددية والبرهان بالتراجع — بكالوريا رياضيات 2024',
        program: 'BAC',
        year: 2024,
        sessionLabel: 'Session Normale',
        levelId: bacId,
        subjectId: mathSubjectId,
        branchId: bacMathBranchId,
        specialty: 'Mathématiques',
        semester: 'Annuel',
        coeff: 7,
        durationMinutes: 210,
        difficultyScore: 7.5,
        difficultyLabel: 'Élevée',
        topics: ['Suites', 'Récurrence', 'Limites'],
      },
      {
        slug: 'qa-bac-se-physique-2023',
        title: 'Mouvement & Ondes — Bac Sciences Expérimentales 2023',
        arabicTitle: 'الحركة والأمواج — بكالوريا علوم تجريبية 2023',
        program: 'BAC',
        year: 2023,
        sessionLabel: 'Session Rattrapage',
        levelId: bacId,
        subjectId: phySubjectId,
        branchId: bacSeBranchId,
        specialty: 'Sciences Expérimentales',
        semester: 'Annuel',
        coeff: 5,
        durationMinutes: 210,
        difficultyScore: 6,
        difficultyLabel: 'Moyenne',
        topics: ['Mécanique', 'Ondes'],
      },
      {
        slug: 'qa-bem-math-2023',
        title: 'Fractions & Proportionnalité — BEM 2023',
        arabicTitle: 'الكسور والتناسبية — شهادة التعليم المتوسط 2023',
        program: 'BEM',
        year: 2023,
        sessionLabel: 'Session Normale',
        levelId: bemId,
        subjectId: mathSubjectId,
        branchId: bemTcBranchId,
        specialty: 'Tronc Commun BEM',
        semester: 'Annuel',
        coeff: 4,
        durationMinutes: 120,
        difficultyScore: 4.5,
        difficultyLabel: 'Facile',
        topics: ['Fractions', 'Proportionnalité', 'Pythagore'],
      },
    ];

    for (const exam of examSeeds) {
      await pool.query(
        `INSERT INTO exams (
           slug, title, arabic_title, program, year, session_label, level_id, subject_id, branch_id,
           specialty, semester, coeff, duration_minutes, difficulty_score, difficulty_label,
           topics_json, source, verification_status, publication_status, content_json
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17, 'VERIFIED', 'PUBLISHED', $18::jsonb)
         ON CONFLICT (slug) DO NOTHING`,
        [
          exam.slug,
          exam.title,
          exam.arabicTitle,
          exam.program,
          exam.year,
          exam.sessionLabel,
          exam.levelId,
          exam.subjectId,
          exam.branchId,
          exam.specialty,
          exam.semester,
          exam.coeff,
          exam.durationMinutes,
          exam.difficultyScore,
          exam.difficultyLabel,
          JSON.stringify(exam.topics),
          'ONEC Algérie — Ministère de l’Éducation Nationale',
          JSON.stringify({ instructions: 'Sujet officiel simulé pour la suite de tests QA.' }),
        ]
      );

      const seededExamRes = await pool.query(`SELECT id FROM exams WHERE slug = $1 LIMIT 1`, [
        exam.slug,
      ]);
      const seededExamId = seededExamRes.rows[0]?.id as number | undefined;
      if (!seededExamId) continue;

      await pool.query(
        `INSERT INTO exam_solutions (
           exam_id, solution_type, is_official, verification_status, summary_text, structured_steps_json
         )
         VALUES ($1, 'OFFICIAL_MINISTRY', true, 'VERIFIED', $2, $3::jsonb)
         ON CONFLICT DO NOTHING`,
        [
          seededExamId,
          `Corrigé officiel de démonstration pour « ${exam.title} ».`,
          JSON.stringify([
            { title: 'Étape 1 — Mise en situation', explanation: 'On reformule les données de l’énoncé.' },
            { title: 'Étape 2 — Résolution', explanation: 'On applique le barème ONEC (0.25 pt).' },
          ]),
        ]
      );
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

export async function setupIsolatedQaDatabase(options?: { allowConcurrent?: boolean }): Promise<string> {
  const testDbName = resolveIsolatedTestDbName();
  const preflight = await checkPostgresPreflight(testDbName);
  if (!preflight.ok) {
    console.error(formatPreflightFailureMessage(preflight));
    process.exit(1);
  }

  await ensureIsolatedDatabaseExists(testDbName);

  const lockPool = createPgPool(testDbName, false);
  let lockAcquired = false;
  try {
    const lockRes = await lockPool.query('SELECT pg_try_advisory_lock($1) as acquired', [
      QA_DB_SETUP_ADVISORY_LOCK_ID,
    ]);
    lockAcquired = Boolean(lockRes.rows[0]?.acquired);
    if (!lockAcquired && !options?.allowConcurrent) {
      throw new Error(
        `Concurrent execution detected: another test process is currently operating on database "${testDbName}". Parallel database resets are prohibited to prevent data corruption.`
      );
    }

    const adminPool = createPgPool(testDbName, true);
    try {
      await adminPool.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
      const appUser = (process.env.SQL_USER || 'postgres').trim();
      if (appUser && /^[a-zA-Z0-9_]+$/.test(appUser)) {
        await adminPool.query(`GRANT ALL ON SCHEMA public TO "${appUser}"`).catch(() => undefined);
        await adminPool.query(`GRANT ALL ON SCHEMA public TO public`).catch(() => undefined);
      }
    } finally {
      await adminPool.end().catch(() => undefined);
    }

    await applySqlMigrations(testDbName);
    await seedDeterministicTaxonomy(testDbName);
    if (process.env.INGEST_TEST_EXAMS === 'true') {
      try {
        await ingestExamDocumentsFromManifest({ dryRun: false });
      } catch (ingestErr) {
        console.warn('[qa-db-setup] Manifest ingestion warning:', ingestErr);
      }
    }
  } finally {
    if (lockAcquired) {
      await lockPool.query('SELECT pg_advisory_unlock($1)', [QA_DB_SETUP_ADVISORY_LOCK_ID]).catch(() => undefined);
    }
    await lockPool.end().catch(() => undefined);
  }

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
