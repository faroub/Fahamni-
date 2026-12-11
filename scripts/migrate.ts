import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolClient } from 'pg';

const MIGRATION_ADVISORY_LOCK_KEY = 74839201;

export class MigrationChecksumMismatchError extends Error {
  public readonly version: string;
  public readonly filename: string;
  public readonly expectedChecksum: string;
  public readonly actualChecksum: string;

  constructor(params: {
    version: string;
    filename: string;
    expectedChecksum: string;
    actualChecksum: string;
  }) {
    super(
      `Migration checksum mismatch for "${params.filename}" (version ${params.version}): recorded=${params.expectedChecksum}, actual=${params.actualChecksum}. Historical applied migrations must remain immutable.`
    );
    this.name = 'MigrationChecksumMismatchError';
    this.version = params.version;
    this.filename = params.filename;
    this.expectedChecksum = params.expectedChecksum;
    this.actualChecksum = params.actualChecksum;
  }
}

export interface DiscoveredMigration {
  version: string;
  filename: string;
  fullPath: string;
  sqlText: string;
  checksumSha256: string;
}

export interface MigrationExecutionEntry {
  version: string;
  filename: string;
  checksumSha256: string;
  status: 'APPLIED' | 'SKIPPED_ALREADY_APPLIED' | 'REAPPLIED_IDEMPOTENT';
  executionMs: number;
}

export interface RunMigrationsResult {
  database: string;
  totalDiscovered: number;
  appliedCount: number;
  skippedCount: number;
  reappliedCount: number;
  entries: MigrationExecutionEntry[];
}

export function computeMigrationChecksum(sqlText: string): string {
  const normalized = sqlText.replace(/\r\n/g, '\n').trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function discoverMigrationFiles(
  migrationsDir = path.resolve(process.cwd(), 'migrations')
): DiscoveredMigration[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const seenVersions = new Set<string>();
  const discovered: DiscoveredMigration[] = [];

  for (const filename of files) {
    const match = /^(\d+)_[a-zA-Z0-9_]+\.sql$/.exec(filename);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${filename}". Expected "<numeric_version>_<snake_case_name>.sql".`
      );
    }

    const version = match[1];
    if (seenVersions.has(version)) {
      throw new Error(`Duplicate migration version prefix "${version}" detected for "${filename}".`);
    }
    seenVersions.add(version);

    const fullPath = path.resolve(migrationsDir, filename);
    const sqlText = fs.readFileSync(fullPath, 'utf8');
    const checksumSha256 = computeMigrationChecksum(sqlText);

    discovered.push({
      version,
      filename,
      fullPath,
      sqlText,
      checksumSha256,
    });
  }

  return discovered;
}

import { parseSqlHostAndPort } from './qa-db-setup.ts';

function createMigrationPgPool(database: string, useAdminCreds = true): Pool {
  const rawHost = (process.env.SQL_HOST || '127.0.0.1').trim();
  const { host, port } = parseSqlHostAndPort(rawHost);
  const isUnixSocketHost = host.startsWith('/');
  const rawSsl = (process.env.SQL_SSL || 'disable').trim().toLowerCase();
  const useSsl = !isUnixSocketHost && (rawSsl === 'require' || rawSsl === 'true');

  const appUser = (process.env.SQL_USER || 'postgres').trim();
  const appPassword = (process.env.SQL_PASSWORD || 'postgres_test_password').trim();

  let user = appUser;
  let password = appPassword;

  if (useAdminCreds && process.env.SQL_ADMIN_USER && process.env.SQL_ADMIN_PASSWORD) {
    const adminUser = process.env.SQL_ADMIN_USER.trim();
    const adminPassword = process.env.SQL_ADMIN_PASSWORD.trim();
    if (adminUser !== 'postgres' || appUser === 'postgres') {
      user = adminUser;
      password = adminPassword;
    }
  }

  return new Pool({
    host,
    port,
    user,
    password,
    database,
    max: 2,
    connectionTimeoutMillis: 10_000,
    ...(useSsl ? { ssl: { rejectUnauthorized: true } } : {}),
  });
}

async function ensureSchemaMigrationsTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      filename text NOT NULL UNIQUE,
      checksum_sha256 text NOT NULL,
      execution_ms integer NOT NULL DEFAULT 0,
      applied_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT schema_migrations_execution_ms_non_negative CHECK (execution_ms >= 0)
    );
    CREATE INDEX IF NOT EXISTS schema_migrations_applied_at_idx
      ON schema_migrations (applied_at DESC);
  `);
}

export async function runDatabaseMigrations(options?: {
  database?: string;
  migrationsDir?: string;
  pool?: Pool;
  reapplyIdempotentSql?: boolean;
  silent?: boolean;
}): Promise<RunMigrationsResult> {
  const database = (options?.database || process.env.SQL_DB_NAME || 'fahamni').trim();
  const discovered = discoverMigrationFiles(options?.migrationsDir);
  const ownsPool = !options?.pool;
  const pool = options?.pool ?? createMigrationPgPool(database, true);
  const client = await pool.connect();

  const entries: MigrationExecutionEntry[] = [];
  let appliedCount = 0;
  let skippedCount = 0;
  let reappliedCount = 0;

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    await ensureSchemaMigrationsTable(client);

    const existingRes = await client.query<{
      version: string;
      filename: string;
      checksum_sha256: string;
    }>('SELECT version, filename, checksum_sha256 FROM schema_migrations ORDER BY version ASC');

    const recordedByVersion = new Map(existingRes.rows.map((row) => [row.version, row]));

    for (const migration of discovered) {
      const existing = recordedByVersion.get(migration.version);
      if (existing) {
        if (existing.checksum_sha256 !== migration.checksumSha256) {
          throw new MigrationChecksumMismatchError({
            version: migration.version,
            filename: migration.filename,
            expectedChecksum: existing.checksum_sha256,
            actualChecksum: migration.checksumSha256,
          });
        }

        if (options?.reapplyIdempotentSql) {
          const startedAt = Date.now();
          await client.query('BEGIN');
          try {
            await client.query(migration.sqlText);
            await client.query('COMMIT');
          } catch (err) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw err;
          }
          const executionMs = Math.max(0, Date.now() - startedAt);
          reappliedCount += 1;
          entries.push({
            version: migration.version,
            filename: migration.filename,
            checksumSha256: migration.checksumSha256,
            status: 'REAPPLIED_IDEMPOTENT',
            executionMs,
          });
          if (!options?.silent) {
            console.log(
              `[db-migrate] Verified & re-applied idempotent migration ${migration.filename} (${executionMs}ms).`
            );
          }
        } else {
          skippedCount += 1;
          entries.push({
            version: migration.version,
            filename: migration.filename,
            checksumSha256: migration.checksumSha256,
            status: 'SKIPPED_ALREADY_APPLIED',
            executionMs: 0,
          });
          if (!options?.silent) {
            console.log(
              `[db-migrate] Skipped already-applied migration ${migration.filename} (checksum verified).`
            );
          }
        }
        continue;
      }

      const startedAt = Date.now();
      await client.query('BEGIN');
      try {
        await client.query(migration.sqlText);
        const executionMs = Math.max(0, Date.now() - startedAt);
        await client.query(
          `INSERT INTO schema_migrations (version, filename, checksum_sha256, execution_ms, applied_at)
           VALUES ($1, $2, $3, $4, now())`,
          [migration.version, migration.filename, migration.checksumSha256, executionMs]
        );
        await client.query('COMMIT');

        appliedCount += 1;
        entries.push({
          version: migration.version,
          filename: migration.filename,
          checksumSha256: migration.checksumSha256,
          status: 'APPLIED',
          executionMs,
        });
        if (!options?.silent) {
          console.log(`[db-migrate] Applied migration ${migration.filename} (${executionMs}ms).`);
        }
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
    }

    // Re-grant privileges on any newly created tables/sequences if adminUser != appUser
    const appUser = (process.env.SQL_USER || '').trim();
    const adminUser = (process.env.SQL_ADMIN_USER || appUser).trim();
    if (appUser && /^[a-zA-Z0-9_]+$/.test(appUser) && adminUser !== appUser) {
      await client.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO "${appUser}"`);
      await client.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO "${appUser}"`);
    }

    return {
      database,
      totalDiscovered: discovered.length,
      appliedCount,
      skippedCount,
      reappliedCount,
      entries,
    };
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]).catch(() => undefined);
    client.release();
    if (ownsPool) {
      await pool.end().catch(() => undefined);
    }
  }
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirect) {
  runDatabaseMigrations()
    .then((result) => {
      console.log(
        `[db-migrate] Completed for "${result.database}": ${result.appliedCount} applied, ${result.skippedCount} skipped, ${result.reappliedCount} re-verified (${result.totalDiscovered} total).`
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error('[db-migrate] Migration failed:', err);
      process.exit(1);
    });
}
