import 'dotenv/config';
import { createPgPool, formatPreflightFailureMessage, parseSqlHostAndPort, resolveIsolatedTestDbName } from './qa-db-setup.ts';
import { discoverMigrationFiles, runDatabaseMigrations } from './migrate.ts';

export const EXPECTED_SCHEMA_TABLES = [
  'profiles',
  'student_profiles',
  'education_levels',
  'academic_years',
  'branches',
  'faculties',
  'departments',
  'universities',
  'subjects',
  'courses',
  'lessons',
  'exercises',
  'exams',
  'exam_solutions',
  'documents',
  'ai_conversations',
  'ai_messages',
  'quizzes',
  'quiz_attempts',
  'quiz_answers',
  'mock_exam_sessions',
  'mock_exam_grades',
  'student_progress',
  'telemetry_performance_records',
  'audit_logs',
  'subscriptions',
  'payments',
  'payment_webhook_events',
  'wallet_ledger_entries',
  'daily_study_tasks',
  'daily_goal_schedules',
  'daily_goal_milestones',
  'learning_activity_events',
  'learning_activity_records',
  'ai_daily_quota_buckets',
  'ai_quota_overrides',
  'ai_usage_ledger',
  'api_rate_limit_buckets',
  'scheduler_leases',
  'notifications',
  'favorites',
] as const;

async function createFreshPureMigrationDatabase(dbName: string): Promise<void> {
  const maintenanceDb = (process.env.SQL_MAINTENANCE_DB || 'postgres').trim();
  const adminPool = createPgPool(maintenanceDb, true);

  try {
    // Terminate any existing connections to the target pure test database
    await adminPool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName]
    );
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
    console.log(`[verify-migrations] Created clean, empty database "${dbName}".`);
  } finally {
    await adminPool.end().catch(() => undefined);
  }
}

async function dropPureMigrationDatabase(dbName: string): Promise<void> {
  const maintenanceDb = (process.env.SQL_MAINTENANCE_DB || 'postgres').trim();
  const adminPool = createPgPool(maintenanceDb, true);

  try {
    await adminPool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [dbName]
    );
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    console.log(`[verify-migrations] Cleaned up test database "${dbName}".`);
  } catch {
    // Teardown fallback
  } finally {
    await adminPool.end().catch(() => undefined);
  }
}

export async function verifyPureMigrationPipeline(targetDbInput?: string): Promise<{
  database: string;
  tablesVerified: number;
  migrationsApplied: number;
}> {
  const rawTarget = targetDbInput || process.env.SQL_DB_NAME_MIGRATION_TEST || 'fahamni_pure_migration_test';
  const targetDb = rawTarget.trim();

  // Safety check: Never operate on non-test DB names
  if (!targetDb.endsWith('_test')) {
    throw new Error(
      `Refusing migration verification: target database name "${targetDb}" must end with "_test".`
    );
  }

  console.log(`=== [MIGRATION AUDIT] Pure SQL Migration Verification on "${targetDb}" ===`);

  // 1. Verify all migration SQL files are structurally valid & ordered
  const discovered = discoverMigrationFiles();
  console.log(`[verify-migrations] Discovered ${discovered.length} migration files (0004 through ${discovered[discovered.length - 1]?.version}).`);

  // 2. Re-create empty test database
  await createFreshPureMigrationDatabase(targetDb);

  let pool: ReturnType<typeof createPgPool> | null = null;
  try {
    // 3. Apply ONLY SQL migration files sequentially (NO drizzle-kit push)
    console.log(`[verify-migrations] Applying pure SQL migrations to "${targetDb}"...`);
    const migResult = await runDatabaseMigrations({
      database: targetDb,
      silent: false,
    });

    console.log(`[verify-migrations] Applied ${migResult.appliedCount} SQL migration files.`);

    // 4. Connect and inspect the resulting PostgreSQL schema
    pool = createPgPool(targetDb, false);
    const tablesRes = await pool.query<{ table_name: string }>(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name ASC;
    `);

    const existingTables = new Set(tablesRes.rows.map((r) => r.table_name));

    const missingTables: string[] = [];
    for (const table of EXPECTED_SCHEMA_TABLES) {
      if (!existingTables.has(table)) {
        missingTables.push(table);
      }
    }

    if (missingTables.length > 0) {
      throw new Error(
        `Migration verification failed: The following ${missingTables.length} tables defined in src/db/schema.ts were NOT created by SQL migrations: ${missingTables.join(', ')}`
      );
    }

    // Reflect Drizzle schema and verify ALL columns exist in pure migration output
    const colsRes = await pool.query<{ table_name: string; column_name: string }>(`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public';
    `);

    const tableCols = new Set(colsRes.rows.map((r) => `${r.table_name}.${r.column_name}`));
    const drizzleSchema = await import('../src/db/schema.ts');

    const missingColumns: string[] = [];
    let totalDrizzleCols = 0;

    for (const [key, val] of Object.entries(drizzleSchema)) {
      if (val && typeof val === 'object') {
        const tableObj = val as any;
        const tableName = tableObj[Symbol.for('drizzle:Name')] || tableObj._?.name;
        const columnsObj = tableObj[Symbol.for('drizzle:Columns')] || tableObj._?.columns;

        if (tableName && columnsObj && typeof columnsObj === 'object') {
          for (const [cKey, cVal] of Object.entries(columnsObj)) {
            const colName = (cVal as any)?.name;
            if (colName) {
              totalDrizzleCols += 1;
              if (!tableCols.has(`${tableName}.${colName}`)) {
                missingColumns.push(`${tableName}.${colName}`);
              }
            }
          }
        }
      }
    }

    if (missingColumns.length > 0) {
      throw new Error(
        `Migration verification failed: The following ${missingColumns.length} columns defined in src/db/schema.ts are MISSING from pure migration output: ${missingColumns.join(', ')}`
      );
    }

    // Verify key indexes and constraints on pure migration output
    const indexRes = await pool.query<{ indexname: string }>(`
      SELECT indexname FROM pg_indexes WHERE schemaname = 'public';
    `);
    const indexes = new Set(indexRes.rows.map((r) => r.indexname));

    const requiredIndexes = [
      'telemetry_metric_name_idx',
      'telemetry_created_at_idx',
      'student_progress_subject_uidx',
      'daily_goal_schedules_user_date_uidx',
      'learning_activity_records_uid_date_subject_unique',
    ];

    for (const idx of requiredIndexes) {
      if (!indexes.has(idx)) {
        throw new Error(`Migration verification failed: Required index "${idx}" is missing from pure migration output.`);
      }
    }

    console.log(
      `[verify-migrations] SUCCESS: All ${EXPECTED_SCHEMA_TABLES.length} tables, ${totalDrizzleCols} columns, and required indexes verified on pure migration output!`
    );

    return {
      database: targetDb,
      tablesVerified: EXPECTED_SCHEMA_TABLES.length,
      migrationsApplied: migResult.appliedCount,
    };
  } finally {
    if (pool) {
      await pool.end().catch(() => undefined);
    }
    await dropPureMigrationDatabase(targetDb);
  }
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  process.argv[1].endsWith('verify-migrations-pure.ts');

if (isDirect) {
  verifyPureMigrationPipeline()
    .then((res) => {
      console.log(`[verify-migrations] Completed successfully for "${res.database}".`);
      process.exit(0);
    })
    .catch((err) => {
      console.error('\n[verify-migrations] MIGRATION VERIFICATION FAILED:', err);
      process.exit(1);
    });
}
