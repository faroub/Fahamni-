import { lte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { apiRateLimitBuckets } from '../db/schema.ts';
import {
  AI_RATE_LIMIT_IP_PER_MIN,
  AI_RATE_LIMIT_USER_PER_MIN,
  AI_RATE_LIMIT_WINDOW_SECONDS,
} from './aiSecurityService.ts';

export class ConcurrencyLimiter {
  private activeCount = 0;
  private queue: (() => void)[] = [];

  constructor(private maxConcurrency: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeCount >= this.maxConcurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.activeCount += 1;
    try {
      return await fn();
    } finally {
      this.activeCount -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }

  get active(): number {
    return this.activeCount;
  }

  get pending(): number {
    return this.queue.length;
  }
}

export interface RateLimitCheckParams {
  endpoint: string;
  account?: { uid: string };
  clientIp?: string;
  userLimitOverride?: number;
  windowSecondsOverride?: number;
}

export interface RateLimitCheckResult {
  allowed: boolean;
  userHits: number;
  userLimit: number;
  ipHits: number;
  ipLimit: number;
  retryAfterSeconds?: number;
}

export async function enforceRateLimitBucket(
  bucketKey: string,
  limit: number,
  windowSeconds: number
): Promise<{ allowed: boolean; currentHits: number; retryAfterSeconds?: number }> {
  const now = new Date();
  const windowStartMs = Math.floor(now.getTime() / (windowSeconds * 1000)) * (windowSeconds * 1000);
  const windowStart = new Date(windowStartMs);
  const expiresAt = new Date(windowStartMs + windowSeconds * 1000 + 10_000);

  const res = await db.execute<{ hit_count: number }>(sql`
    INSERT INTO api_rate_limit_buckets (bucket_key, window_start, expires_at, hit_count, updated_at)
    VALUES (${bucketKey}, ${windowStart}, ${expiresAt}, 1, NOW())
    ON CONFLICT (bucket_key, window_start)
    DO UPDATE SET
      hit_count = api_rate_limit_buckets.hit_count + 1,
      updated_at = NOW()
    RETURNING hit_count;
  `);

  const hitCount = res.rows[0]?.hit_count ?? 1;
  const allowed = hitCount <= limit;
  const retryAfterSeconds = allowed
    ? undefined
    : Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 1000));

  return { allowed, currentHits: hitCount, retryAfterSeconds };
}

export async function clearExpiredRateLimitBuckets(): Promise<number> {
  const res = await db
    .delete(apiRateLimitBuckets)
    .where(lte(apiRateLimitBuckets.expiresAt, new Date()));
  return res.rowCount ?? 0;
}

export async function enforceAiRateLimits(
  params: RateLimitCheckParams
): Promise<RateLimitCheckResult> {
  const windowSec = params.windowSecondsOverride ?? AI_RATE_LIMIT_WINDOW_SECONDS;
  const userLimit = params.userLimitOverride ?? AI_RATE_LIMIT_USER_PER_MIN;
  const ipLimit = AI_RATE_LIMIT_IP_PER_MIN;

  let userAllowed = true;
  let userHits = 0;
  let userRetryAfter: number | undefined;

  if (params.account?.uid) {
    const userBucket = `ai_usr_${params.endpoint}_${params.account.uid}`;
    const userCheck = await enforceRateLimitBucket(userBucket, userLimit, windowSec);
    userAllowed = userCheck.allowed;
    userHits = userCheck.currentHits;
    userRetryAfter = userCheck.retryAfterSeconds;
  }

  let ipAllowed = true;
  let ipHits = 0;
  let ipRetryAfter: number | undefined;

  if (params.clientIp) {
    const ipBucket = `ai_ip_${params.endpoint}_${params.clientIp}`;
    const ipCheck = await enforceRateLimitBucket(ipBucket, ipLimit, windowSec);
    ipAllowed = ipCheck.allowed;
    ipHits = ipCheck.currentHits;
    ipRetryAfter = ipCheck.retryAfterSeconds;
  }

  const allowed = userAllowed && ipAllowed;
  const retryAfterSeconds =
    !allowed ? Math.max(userRetryAfter ?? 0, ipRetryAfter ?? 0) : undefined;

  return {
    allowed,
    userHits,
    userLimit,
    ipHits,
    ipLimit,
    retryAfterSeconds,
  };
}
