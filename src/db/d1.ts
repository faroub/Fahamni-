import { drizzle } from 'drizzle-orm/d1';
import * as schema from './schema.d1.ts';
import { logger } from '../lib/logger.ts';

/**
 * Minimal D1Database interface mirroring Cloudflare's D1 binding.
 * Installed @cloudflare/workers-types can replace this later.
 */
export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
  exec(sql: string): Promise<D1Result>;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  run(): Promise<D1Result>;
  first<T = unknown>(opts?: { type?: 'json' | 'array' | 'number' | 'boolean' }): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  raw(): D1PreparedStatement;
}

export interface D1Result {
  success: boolean;
  meta?: {
    duration: number;
    changes: number;
    last_row_id: number | null;
    rows_read: number;
    rows_written: number;
  };
  error?: string;
}

/**
 * Creates a Drizzle ORM instance bound to a Cloudflare D1 database.
 *
 * In Cloudflare Pages/Workers, the D1Database is passed as a binding.
 * Call `createD1Db(env.DB)` in your function handler.
 */
export function createD1Db(d1: D1Database) {
  return drizzle(d1 as unknown as Parameters<typeof drizzle>[0], { schema });
}

export type D1Db = ReturnType<typeof createD1Db>;

/**
 * D1 health check: runs a lightweight query and returns latency.
 * D1 does not have connection pools; each query is an HTTP fetch to the D1 backend.
 */
export async function checkD1DatabaseReadiness(d1: D1Database, timeoutMs = 2500): Promise<{
  ok: boolean;
  latencyMs: number;
  reason?: string;
}> {
  const startedAt = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      (async () => {
        const stmt = d1.prepare('SELECT 1');
        await stmt.run();
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('D1 readiness ping timed out')), timeoutMs);
        timer.unref();
      }),
    ]);
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      reason: 'D1_DATABASE_PING_FAILED',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * D1 does not have a persistent connection pool to close.
 * This is a no-op kept for API compatibility with the PostgreSQL shutdown path.
 */
export async function closeD1Database(): Promise<void> {
  // D1 is HTTP-based; nothing to close.
  logger.debug('d1_close_noop', { message: 'D1 has no persistent pool to close' });
}

/**
 * Determines if a D1 error is transient (worth retrying).
 */
export function isD1TransientError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: unknown; message?: unknown };
  const message = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';

  if (
    message.includes('timeout') ||
    message.includes('network') ||
    message.includes('unavailable') ||
    message.includes('rate limit') ||
    message.includes('too many requests')
  ) {
    return true;
  }

  return false;
}
