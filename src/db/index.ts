import { drizzle } from 'drizzle-orm/node-postgres';
import { Client, Pool } from 'pg';
import * as schema from './schema.ts';
import { logger } from '../lib/logger.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min || num > max) return fallback;
  return num;
}

const configuredPoolMax = parseBoundedInt(process.env.SQL_POOL_MAX, 15, 2, 100);
const configuredConnectionTimeoutMs = parseBoundedInt(
  process.env.SQL_POOL_CONNECTION_TIMEOUT_MS,
  10_000,
  1_000,
  60_000
);
const configuredIdleTimeoutMs = parseBoundedInt(
  process.env.SQL_POOL_IDLE_TIMEOUT_MS,
  30_000,
  1_000,
  300_000
);
const configuredStatementTimeoutMs = parseBoundedInt(
  process.env.SQL_STATEMENT_TIMEOUT_MS,
  30_000,
  1_000,
  300_000
);

import {
  buildPgPoolOrClientConfig,
  resolvePgConnection,
} from './connectionConfig.ts';

function buildPgConnectionConfig(options?: { preferUnpooled?: boolean }) {
  const { _meta, ...pgConfig } = buildPgPoolOrClientConfig({
    preferUnpooled: options?.preferUnpooled,
    connectionTimeoutMillis: configuredConnectionTimeoutMs,
  });
  return { pgConfig, meta: _meta };
}

/**
 * Returns false when connecting strictly via a Neon/PgBouncer transaction pooler
 * without an unpooled direct URL, because persistent LISTEN/NOTIFY is unsupported
 * on transaction-mode poolers.
 */
export function isCrossReplicaPgListenSupported(): boolean {
  try {
    const resolved = resolvePgConnection({ preferUnpooled: true });
    return !resolved.isPooledEndpoint;
  } catch {
    return false;
  }
}

/**
 * Creates a dedicated PostgreSQL client outside the query pool for long-lived
 * LISTEN/NOTIFY subscriptions so listeners never exhaust pooled query slots.
 */
export function createDedicatedPgClient(): Client {
  const { pgConfig } = buildPgConnectionConfig({ preferUnpooled: true });
  return new Client({
    ...pgConfig,
    application_name: 'fahamni-sse-listener',
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
  });
}

export const createPool = () => {
  if (!global._postgresPool) {
    const { pgConfig, meta } = buildPgConnectionConfig({ preferUnpooled: false });
    global._postgresPool = new Pool({
      ...pgConfig,
      max: configuredPoolMax,
      idleTimeoutMillis: configuredIdleTimeoutMs,
      // Transaction-mode poolers (e.g. Neon -pooler) reject unknown startup params like statement_timeout;
      // use pg client-side query_timeout for pooled endpoints and server statement_timeout for direct connections.
      ...(meta.isPooledEndpoint
        ? { query_timeout: configuredStatementTimeoutMs }
        : { statement_timeout: configuredStatementTimeoutMs }),
      allowExitOnIdle: false,
    });

    global._postgresPool.on('error', (err) => {
      logger.error('postgres_idle_client_error', {
        error: err,
      });
    });
  }
  return global._postgresPool;
};

const pool = createPool();

export const db = drizzle(pool, { schema });

export interface DatabasePoolStats {
  maxPoolSize: number;
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}

export function getDatabasePoolStats(): DatabasePoolStats {
  return {
    maxPoolSize: configuredPoolMax,
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
  };
}

export function isDatabaseTransientOrExhaustionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown; cause?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const message = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';

  if (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === '57P01' || // admin_shutdown
    code === '57P02' || // crash_shutdown
    code === '57P03' || // cannot_connect_now
    code === '53300' || // too_many_connections
    code === '53400' || // configuration_limit_exceeded
    code === '08006' || // connection_failure
    code === '08001' // sqlclient_unable_to_establish_sqlconnection
  ) {
    return true;
  }

  if (
    message.includes('timeout exceeded when trying to connect') ||
    message.includes('connection terminated unexpectedly') ||
    message.includes('sorry, too many clients already') ||
    message.includes('cannot use a pool after calling end') ||
    message.includes('statement timeout')
  ) {
    return true;
  }

  if (errObj.cause) {
    return isDatabaseTransientOrExhaustionError(errObj.cause);
  }
  return false;
}

export async function checkDatabaseReadiness(timeoutMs = 2500): Promise<{
  ok: boolean;
  latencyMs: number;
  pool: DatabasePoolStats;
  reason?: string;
}> {
  const startedAt = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      pool.query('SELECT 1'),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Database readiness ping timed out')), timeoutMs);
        timer.unref();
      }),
    ]);
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      pool: getDatabasePoolStats(),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      pool: getDatabasePoolStats(),
      reason: isDatabaseTransientOrExhaustionError(err)
        ? 'DATABASE_UNAVAILABLE_OR_EXHAUSTED'
        : 'DATABASE_PING_FAILED',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let poolClosed = false;

export async function closeDatabasePool(timeoutMs = 5000): Promise<void> {
  if (poolClosed) return;
  poolClosed = true;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      pool.end(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref();
      }),
    ]);
    global._postgresPool = undefined;
  } catch (err) {
    logger.warn('postgres_pool_close_warning', { error: err });
  } finally {
    if (timer) clearTimeout(timer);
  }
}
