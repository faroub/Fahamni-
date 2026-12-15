import 'dotenv/config';
import { resolvePgConnection } from '../src/db/connectionConfig.ts';
import { createPgPool } from './qa-db-setup.ts';

export async function waitForPostgresContainer(options?: {
  timeoutMs?: number;
  intervalMs?: number;
}): Promise<boolean> {
  const timeoutMs = options?.timeoutMs ?? 30_000;
  const intervalMs = options?.intervalMs ?? 1_000;
  const startTime = Date.now();

  const resolved = resolvePgConnection({
    preferUnpooled: true,
    defaultLocalhostDb: 'postgres',
  });
  const maintenanceDb =
    resolved.source === 'url'
      ? resolved.database || 'postgres'
      : (process.env.SQL_MAINTENANCE_DB || 'postgres').trim();

  process.stdout.write(
    `[test-db] Waiting for PostgreSQL readiness at ${resolved.host}:${resolved.port}... `
  );

  let attempt = 0;
  while (Date.now() - startTime < timeoutMs) {
    attempt += 1;
    const pool = createPgPool(maintenanceDb, true);
    try {
      await pool.query('SELECT 1');
      await pool.end().catch(() => undefined);
      process.stdout.write(`OK (ready in ${((Date.now() - startTime) / 1000).toFixed(1)}s)\n`);
      return true;
    } catch {
      await pool.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }

  process.stdout.write(`FAILED (timed out after ${(timeoutMs / 1000).toFixed(0)}s)\n`);
  return false;
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  process.argv[1].includes('wait-for-postgres');

if (isDirect) {
  waitForPostgresContainer()
    .then((ready) => {
      if (ready) {
        process.exit(0);
      } else {
        console.error('[test-db] PostgreSQL container did not become ready within timeout.');
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error('[test-db] Error waiting for PostgreSQL:', err);
      process.exit(1);
    });
}
