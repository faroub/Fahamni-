import crypto from 'crypto';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  aiDailyQuotaBuckets,
  aiQuotaOverrides,
  aiUsageLedger,
  auditLogs,
  profiles,
  studentProfiles,
  subscriptions,
} from '../db/schema.ts';

export type AiPlanTier = 'FREE' | 'STUDENT_PRO' | 'PREMIUM';

export type AiTrackedEndpoint =
  | '/api/tutor/solve'
  | '/api/tutor/generate-artifact'
  | '/api/practice/submit-answer'
  | '/api/practice/hint'
  | '/api/exam/grade'
  | '/api/dashboard/study-companion';

export const PLAN_DAILY_AI_LIMITS: Record<AiPlanTier, number> = {
  FREE: 15,
  STUDENT_PRO: 100,
  PREMIUM: 500,
};

export const ADMIN_DEFAULT_DAILY_AI_LIMIT = 1000;
export const DEFAULT_AI_RESERVATION_LEASE_MS = 90_000; // 90s lease for crash/restart recovery
export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 60_000; // 60s timeout guard for Gemini calls
export const QUOTA_TIMEZONE = 'UTC' as const;

export interface UtcQuotaWindow {
  quotaDateUtc: string; // YYYY-MM-DD
  windowStart: Date;
  resetsAt: Date;
  resetsAtIso: string;
  retryAfterSeconds: number;
  timezone: 'UTC';
}

export interface ServerAiEntitlement {
  uid: string;
  role: 'STUDENT' | 'ADMIN';
  planTier: AiPlanTier;
  baseDailyLimit: number;
  dailyLimit: number;
  isUnlimited: boolean;
  adminExceptionApplied: boolean;
  overrideReason: string | null;
}

export interface DailyAiUsage {
  usedToday: number;
  consumedToday: number;
  reservedInFlight: number;
  dailyLimit: number;
  remaining: number;
  planTier: AiPlanTier;
  quotaDateUtc: string;
  resetsAtIso: string;
  retryAfterSeconds: number;
  timezone: 'UTC';
  adminExceptionApplied: boolean;
  isUnlimited: boolean;
}

export class AiQuotaError extends Error {
  statusCode: number;
  code: string;
  usage?: DailyAiUsage;

  constructor(statusCode: number, code: string, message: string, usage?: DailyAiUsage) {
    super(message);
    this.name = 'AiQuotaError';
    this.statusCode = statusCode;
    this.code = code;
    this.usage = usage;
  }
}

export class AiQuotaExceededError extends AiQuotaError {
  declare usage: DailyAiUsage;

  constructor(usage: DailyAiUsage) {
    super(
      429,
      'AI_DAILY_QUOTA_EXCEEDED',
      `Daily AI quota reached (${usage.usedToday}/${usage.dailyLimit} requests for your ${usage.planTier} plan). Resets at ${usage.resetsAtIso} (UTC) or upgrade your plan for higher daily limits.`,
      usage
    );
    this.name = 'AiQuotaExceededError';
    this.usage = usage;
  }
}

export class AiRequestTimeoutError extends Error {
  statusCode = 504;
  code = 'AI_REQUEST_TIMEOUT';

  constructor(timeoutMs: number) {
    super(`AI request timed out after ${Math.round(timeoutMs / 1000)}s. No quota was consumed.`);
    this.name = 'AiRequestTimeoutError';
  }
}

export function getUtcQuotaWindow(now: Date = new Date()): UtcQuotaWindow {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const day = now.getUTCDate();
  const windowStart = new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
  const resetsAt = new Date(windowStart.getTime() + 24 * 60 * 60 * 1000);
  const quotaDateUtc = windowStart.toISOString().slice(0, 10);
  const retryAfterSeconds = Math.max(1, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000));

  return {
    quotaDateUtc,
    windowStart,
    resetsAt,
    resetsAtIso: resetsAt.toISOString(),
    retryAfterSeconds,
    timezone: QUOTA_TIMEZONE,
  };
}

export function normalizeAiIdempotencyKey(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length < 8 || trimmed.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    throw new AiQuotaError(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'Idempotency-Key must be 8-128 characters using letters, digits, ".", "_", ":", or "-".'
    );
  }
  return trimmed;
}

export function hashRequestFingerprint(payload: unknown): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload ?? {});
  return crypto.createHash('sha256').update(serialized).digest('hex');
}

function normalizePlanTier(raw?: string | null): AiPlanTier {
  if (raw === 'PREMIUM' || raw === 'STUDENT_PRO' || raw === 'FREE') {
    return raw;
  }
  return 'FREE';
}

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type QueryRunner = typeof db | DbTransaction;

/**
 * Authoritatively resolves a user's AI daily entitlement strictly from server-side
 * database tables (`profiles`, `student_profiles`, `subscriptions`, `ai_quota_overrides`).
 * Never trusts client-supplied plan or role claims.
 */
export async function resolveServerAiEntitlement(
  runner: QueryRunner,
  uid: string,
  now: Date = new Date()
): Promise<ServerAiEntitlement> {
  const profileRows = await runner
    .select({
      uid: profiles.uid,
      role: profiles.role,
      isActive: profiles.isActive,
    })
    .from(profiles)
    .where(eq(profiles.uid, uid))
    .limit(1);

  const studentRows = await runner
    .select({
      planTier: studentProfiles.planTier,
    })
    .from(studentProfiles)
    .where(eq(studentProfiles.profileUid, uid))
    .limit(1);

  const activeSubRows = await runner
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.profileUid, uid), eq(subscriptions.status, 'ACTIVE')))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);

  const overrideRows = await runner
    .select()
    .from(aiQuotaOverrides)
    .where(eq(aiQuotaOverrides.profileUid, uid))
    .limit(1);

  const profileRow = profileRows[0];
  if (!profileRow) {
    throw new AiQuotaError(404, 'USER_NOT_FOUND', 'Account profile not found.');
  }
  if (!profileRow.isActive) {
    throw new AiQuotaError(403, 'ACCOUNT_DEACTIVATED', 'This account has been deactivated.');
  }

  const role: 'STUDENT' | 'ADMIN' = profileRow.role === 'ADMIN' ? 'ADMIN' : 'STUDENT';
  const activeSub = activeSubRows[0] ?? null;

  // Determine active tier strictly from server subscription/profile state, rejecting expired paid periods
  let resolvedTier: AiPlanTier;
  let baseDailyLimit: number;

  if (activeSub) {
    const isExpiredPaid =
      activeSub.planTier !== 'FREE' &&
      activeSub.currentPeriodEnd !== null &&
      activeSub.currentPeriodEnd.getTime() < now.getTime();

    if (isExpiredPaid) {
      resolvedTier = 'FREE';
      baseDailyLimit = PLAN_DAILY_AI_LIMITS.FREE;
    } else {
      resolvedTier = normalizePlanTier(activeSub.planTier);
      const catalogLimit = PLAN_DAILY_AI_LIMITS[resolvedTier];
      baseDailyLimit =
        activeSub.aiDailyLimit > 0 && activeSub.aiDailyLimit <= catalogLimit
          ? activeSub.aiDailyLimit
          : catalogLimit;
    }
  } else {
    resolvedTier = normalizePlanTier(studentRows[0]?.planTier);
    baseDailyLimit = PLAN_DAILY_AI_LIMITS[resolvedTier];
  }

  let dailyLimit = baseDailyLimit;
  let isUnlimited = false;
  let adminExceptionApplied = false;
  let overrideReason: string | null = null;

  // Built-in server-verified administrator allowance
  if (role === 'ADMIN') {
    dailyLimit = Math.max(baseDailyLimit, ADMIN_DEFAULT_DAILY_AI_LIMIT);
    adminExceptionApplied = true;
    overrideReason = 'Server-verified ADMIN role';
  }

  // Explicit admin-granted quota override from ai_quota_overrides (if non-expired)
  const override = overrideRows[0];
  if (override && (!override.expiresAt || override.expiresAt.getTime() > now.getTime())) {
    adminExceptionApplied = true;
    overrideReason = override.reason || 'Administrative quota exception';
    if (override.isUnlimited) {
      isUnlimited = true;
      dailyLimit = Math.max(dailyLimit, override.overrideDailyLimit ?? 100_000);
    } else if (override.overrideDailyLimit && override.overrideDailyLimit > 0) {
      dailyLimit = override.overrideDailyLimit;
    }
  }

  return {
    uid,
    role,
    planTier: resolvedTier,
    baseDailyLimit,
    dailyLimit,
    isUnlimited,
    adminExceptionApplied,
    overrideReason,
  };
}

function buildUsageSnapshot(params: {
  consumedUnits: number;
  reservedUnits: number;
  entitlement: ServerAiEntitlement;
  window: UtcQuotaWindow;
}): DailyAiUsage {
  const consumedToday = Math.max(0, params.consumedUnits);
  const reservedInFlight = Math.max(0, params.reservedUnits);
  const usedToday = consumedToday + reservedInFlight;
  const remaining = params.entitlement.isUnlimited
    ? Math.max(0, params.entitlement.dailyLimit - usedToday)
    : Math.max(0, params.entitlement.dailyLimit - usedToday);

  return {
    usedToday,
    consumedToday,
    reservedInFlight,
    dailyLimit: params.entitlement.dailyLimit,
    remaining,
    planTier: params.entitlement.planTier,
    quotaDateUtc: params.window.quotaDateUtc,
    resetsAtIso: params.window.resetsAtIso,
    retryAfterSeconds: params.window.retryAfterSeconds,
    timezone: params.window.timezone,
    adminExceptionApplied: params.entitlement.adminExceptionApplied,
    isUnlimited: params.entitlement.isUnlimited,
  };
}

/**
 * Reclaims any expired in-flight reservations for a locked bucket row and reconciles
 * `reserved_units` against the authoritative active RESERVED ledger rows.
 * Must ONLY be called while holding a `FOR UPDATE` lock on the bucket row.
 */
async function reclaimExpiredReservationsForLockedBucket(
  tx: DbTransaction,
  bucketId: number,
  uid: string,
  quotaDateUtc: string,
  now: Date
): Promise<number> {
  // Mark expired RESERVED entries as EXPIRED
  await tx
    .update(aiUsageLedger)
    .set({
      status: 'EXPIRED',
      failureReason: 'Reservation lease expired (timeout or server restart).',
      finalizedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(aiUsageLedger.profileUid, uid),
        eq(aiUsageLedger.quotaDateUtc, quotaDateUtc),
        eq(aiUsageLedger.status, 'RESERVED'),
        lte(aiUsageLedger.expiresAt, now)
      )
    );

  // Recompute exact live RESERVED units for this bucket so drift is impossible after crashes
  const [liveSumRow] = await tx
    .select({
      activeReserved: sql<number>`coalesce(sum(${aiUsageLedger.units}), 0)::int`,
    })
    .from(aiUsageLedger)
    .where(
      and(
        eq(aiUsageLedger.profileUid, uid),
        eq(aiUsageLedger.quotaDateUtc, quotaDateUtc),
        eq(aiUsageLedger.status, 'RESERVED')
      )
    );

  const exactReserved = Math.max(0, Number(liveSumRow?.activeReserved ?? 0));

  await tx
    .update(aiDailyQuotaBuckets)
    .set({
      reservedUnits: exactReserved,
      updatedAt: now,
    })
    .where(eq(aiDailyQuotaBuckets.id, bucketId));

  return exactReserved;
}

/**
 * Returns authoritative daily AI usage for a user, reclaiming any expired leases first.
 */
export async function getCentralizedDailyAiUsage(
  uid: string,
  now: Date = new Date()
): Promise<DailyAiUsage> {
  const window = getUtcQuotaWindow(now);

  return db.transaction(async (tx) => {
    const entitlement = await resolveServerAiEntitlement(tx, uid, now);

    const bucketRows = await tx
      .select()
      .from(aiDailyQuotaBuckets)
      .where(
        and(
          eq(aiDailyQuotaBuckets.profileUid, uid),
          eq(aiDailyQuotaBuckets.quotaDateUtc, window.quotaDateUtc)
        )
      )
      .for('update');

    const bucket = bucketRows[0];
    if (!bucket) {
      return buildUsageSnapshot({
        consumedUnits: 0,
        reservedUnits: 0,
        entitlement,
        window,
      });
    }

    const activeReserved = await reclaimExpiredReservationsForLockedBucket(
      tx,
      bucket.id,
      uid,
      window.quotaDateUtc,
      now
    );

    return buildUsageSnapshot({
      consumedUnits: bucket.consumedUnits,
      reservedUnits: activeReserved,
      entitlement,
      window,
    });
  });
}

export interface ReserveAiQuotaResult<T = unknown> {
  replayed: boolean;
  cachedResponse?: T;
  reservationToken: string;
  bucketId: number;
  quotaDateUtc: string;
  usage: DailyAiUsage;
}

/**
 * Atomically reserves AI quota units for a user using PostgreSQL row locking
 * (`FOR UPDATE`) and conditional bucket updates. Prevents concurrent over-consumption,
 * reclaims expired leases, and deduplicates retries via Idempotency-Key + request hash.
 */
export async function reserveAiQuota<T = unknown>(input: {
  uid: string;
  endpoint: AiTrackedEndpoint;
  units?: number;
  idempotencyKey?: string | null;
  requestHash?: string | null;
  modelName?: string;
  leaseMs?: number;
  metadata?: Record<string, unknown>;
  now?: Date;
}): Promise<ReserveAiQuotaResult<T>> {
  const now = input.now ?? new Date();
  const window = getUtcQuotaWindow(now);
  const units = Math.max(1, Math.round(input.units ?? 1));
  const leaseMs = Math.max(5_000, Math.min(300_000, input.leaseMs ?? DEFAULT_AI_RESERVATION_LEASE_MS));
  const idempotencyKey = normalizeAiIdempotencyKey(input.idempotencyKey);
  const modelName = input.modelName ?? 'gemini-4-hydrogen';

  return db.transaction(async (tx) => {
    const entitlement = await resolveServerAiEntitlement(tx, input.uid, now);

    // 1. Atomically ensure today's UTC bucket row exists
    await tx
      .insert(aiDailyQuotaBuckets)
      .values({
        profileUid: input.uid,
        quotaDateUtc: window.quotaDateUtc,
        consumedUnits: 0,
        reservedUnits: 0,
        effectiveLimit: entitlement.dailyLimit,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [aiDailyQuotaBuckets.profileUid, aiDailyQuotaBuckets.quotaDateUtc],
      });

    // 2. Lock the user's daily quota bucket row to serialize all parallel requests
    const [lockedBucket] = await tx
      .select()
      .from(aiDailyQuotaBuckets)
      .where(
        and(
          eq(aiDailyQuotaBuckets.profileUid, input.uid),
          eq(aiDailyQuotaBuckets.quotaDateUtc, window.quotaDateUtc)
        )
      )
      .for('update');

    if (!lockedBucket) {
      throw new AiQuotaError(500, 'QUOTA_BUCKET_ERROR', 'Unable to lock daily AI quota bucket.');
    }

    // 3. Reclaim expired reservations (timeouts / crashed processes / restarts)
    const activeReserved = await reclaimExpiredReservationsForLockedBucket(
      tx,
      lockedBucket.id,
      input.uid,
      window.quotaDateUtc,
      now
    );

    const currentConsumed = lockedBucket.consumedUnits;

    // 4. Duplicate submission / retry protection via Idempotency-Key
    let reusableLedgerRowId: number | null = null;

    if (idempotencyKey) {
      const [existingLedger] = await tx
        .select()
        .from(aiUsageLedger)
        .where(
          and(
            eq(aiUsageLedger.profileUid, input.uid),
            eq(aiUsageLedger.endpoint, input.endpoint),
            eq(aiUsageLedger.idempotencyKey, idempotencyKey)
          )
        )
        .for('update');

      if (existingLedger) {
        const storedHash =
          typeof existingLedger.metadataJson?.requestHash === 'string'
            ? existingLedger.metadataJson.requestHash
            : null;

        if (storedHash && input.requestHash && storedHash !== input.requestHash) {
          throw new AiQuotaError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'This Idempotency-Key was already used for a different AI request payload.'
          );
        }

        if (existingLedger.status === 'CONSUMED') {
          const usage = buildUsageSnapshot({
            consumedUnits: currentConsumed,
            reservedUnits: activeReserved,
            entitlement,
            window,
          });
          return {
            replayed: true,
            cachedResponse: existingLedger.metadataJson?.cachedResponse as T | undefined,
            reservationToken: existingLedger.reservationToken,
            bucketId: lockedBucket.id,
            quotaDateUtc: window.quotaDateUtc,
            usage,
          };
        }

        if (existingLedger.status === 'RESERVED') {
          throw new AiQuotaError(
            409,
            'AI_REQUEST_IN_PROGRESS',
            'An identical AI request with this Idempotency-Key is already in progress. Please wait for it to complete.'
          );
        }

        // Previous attempt was RELEASED or EXPIRED (failed/timed out): safe to retry on same idempotency row
        reusableLedgerRowId = existingLedger.id;
      }
    }

    // 5. Enforce quota limit before conditional atomic increment
    if (!entitlement.isUnlimited && currentConsumed + activeReserved + units > entitlement.dailyLimit) {
      const exhaustedUsage = buildUsageSnapshot({
        consumedUnits: currentConsumed,
        reservedUnits: activeReserved,
        entitlement,
        window,
      });
      throw new AiQuotaExceededError(exhaustedUsage);
    }

    // 6. Conditional atomic bucket increment (defense-in-depth SQL guard)
    const updatedBuckets = await tx
      .update(aiDailyQuotaBuckets)
      .set({
        reservedUnits: sql`${aiDailyQuotaBuckets.reservedUnits} + ${units}`,
        effectiveLimit: entitlement.dailyLimit,
        updatedAt: now,
      })
      .where(
        entitlement.isUnlimited
          ? eq(aiDailyQuotaBuckets.id, lockedBucket.id)
          : and(
              eq(aiDailyQuotaBuckets.id, lockedBucket.id),
              sql`(${aiDailyQuotaBuckets.consumedUnits} + ${aiDailyQuotaBuckets.reservedUnits} + ${units}) <= ${entitlement.dailyLimit}`
            )
      )
      .returning();

    if (updatedBuckets.length === 0) {
      const exhaustedUsage = buildUsageSnapshot({
        consumedUnits: currentConsumed,
        reservedUnits: activeReserved,
        entitlement,
        window,
      });
      throw new AiQuotaExceededError(exhaustedUsage);
    }

    const updatedBucket = updatedBuckets[0];
    const reservationToken = `aiq_${crypto.randomUUID()}`;
    const expiresAt = new Date(now.getTime() + leaseMs);
    const ledgerMetadata: Record<string, unknown> = {
      ...(input.metadata ?? {}),
      ...(input.requestHash ? { requestHash: input.requestHash } : {}),
    };

    if (reusableLedgerRowId !== null) {
      await tx
        .update(aiUsageLedger)
        .set({
          reservationToken,
          quotaDateUtc: window.quotaDateUtc,
          units,
          planTier: entitlement.planTier,
          dailyLimitSnapshot: entitlement.dailyLimit,
          adminExceptionApplied: entitlement.adminExceptionApplied,
          status: 'RESERVED',
          failureReason: null,
          modelName,
          expiresAt,
          finalizedAt: null,
          metadataJson: ledgerMetadata,
          updatedAt: now,
        })
        .where(eq(aiUsageLedger.id, reusableLedgerRowId));
    } else {
      await tx.insert(aiUsageLedger).values({
        reservationToken,
        profileUid: input.uid,
        quotaDateUtc: window.quotaDateUtc,
        endpoint: input.endpoint,
        idempotencyKey,
        units,
        planTier: entitlement.planTier,
        dailyLimitSnapshot: entitlement.dailyLimit,
        adminExceptionApplied: entitlement.adminExceptionApplied,
        status: 'RESERVED',
        modelName,
        expiresAt,
        metadataJson: ledgerMetadata,
      });
    }

    const usage = buildUsageSnapshot({
      consumedUnits: updatedBucket.consumedUnits,
      reservedUnits: updatedBucket.reservedUnits,
      entitlement,
      window,
    });

    return {
      replayed: false,
      reservationToken,
      bucketId: updatedBucket.id,
      quotaDateUtc: window.quotaDateUtc,
      usage,
    };
  });
}

/**
 * Atomically converts a RESERVED quota slot into permanently CONSUMED usage.
 */
export async function commitAiQuotaReservation(
  input: {
    uid: string;
    reservationToken: string;
    tokenEstimate?: number;
    cachedResponse?: unknown;
    now?: Date;
  },
  internalOptions?: {
    beforeCommitHook?: () => Promise<void>;
  }
): Promise<DailyAiUsage> {
  const now = input.now ?? new Date();

  return db.transaction(async (tx) => {
    const [lookupLedger] = await tx
      .select({
        id: aiUsageLedger.id,
        quotaDateUtc: aiUsageLedger.quotaDateUtc,
      })
      .from(aiUsageLedger)
      .where(
        and(
          eq(aiUsageLedger.reservationToken, input.reservationToken),
          eq(aiUsageLedger.profileUid, input.uid)
        )
      )
      .limit(1);

    if (!lookupLedger) {
      throw new AiQuotaError(404, 'RESERVATION_NOT_FOUND', 'AI quota reservation not found.');
    }

    // Consistent lock ordering: bucket -> ledger
    const [lockedBucket] = await tx
      .select()
      .from(aiDailyQuotaBuckets)
      .where(
        and(
          eq(aiDailyQuotaBuckets.profileUid, input.uid),
          eq(aiDailyQuotaBuckets.quotaDateUtc, lookupLedger.quotaDateUtc)
        )
      )
      .for('update');

    const [ledger] = await tx
      .select()
      .from(aiUsageLedger)
      .where(eq(aiUsageLedger.id, lookupLedger.id))
      .for('update');

    const entitlement = await resolveServerAiEntitlement(tx, input.uid, now);
    const window = getUtcQuotaWindow(now);

    if (!lockedBucket || !ledger) {
      throw new AiQuotaError(500, 'QUOTA_COMMIT_ERROR', 'Unable to lock quota reservation for commit.');
    }

    let consumedUnits = lockedBucket.consumedUnits;
    let reservedUnits = lockedBucket.reservedUnits;

    const mergedMeta: Record<string, unknown> = {
      ...(ledger.metadataJson ?? {}),
    };
    if (input.cachedResponse !== undefined) {
      // Only cache bounded response objects (< 64 KB) for idempotent retries
      const serialized = JSON.stringify(input.cachedResponse);
      if (serialized.length <= 65_536) {
        mergedMeta.cachedResponse = input.cachedResponse;
      }
    }

    if (ledger.status === 'RESERVED') {
      const [updatedBucket] = await tx
        .update(aiDailyQuotaBuckets)
        .set({
          consumedUnits: sql`${aiDailyQuotaBuckets.consumedUnits} + ${ledger.units}`,
          reservedUnits: sql`GREATEST(0, ${aiDailyQuotaBuckets.reservedUnits} - ${ledger.units})`,
          effectiveLimit: entitlement.dailyLimit,
          updatedAt: now,
        })
        .where(eq(aiDailyQuotaBuckets.id, lockedBucket.id))
        .returning();

      await tx
        .update(aiUsageLedger)
        .set({
          status: 'CONSUMED',
          tokenEstimate: Math.max(0, Math.round(input.tokenEstimate ?? 0)),
          finalizedAt: now,
          updatedAt: now,
          metadataJson: mergedMeta,
        })
        .where(eq(aiUsageLedger.id, ledger.id));

      consumedUnits = updatedBucket.consumedUnits;
      reservedUnits = updatedBucket.reservedUnits;
    } else if (ledger.status === 'EXPIRED') {
      // Gemini returned after lease expired: charge consumed_units without double-decrementing reserved_units
      const [updatedBucket] = await tx
        .update(aiDailyQuotaBuckets)
        .set({
          consumedUnits: sql`${aiDailyQuotaBuckets.consumedUnits} + ${ledger.units}`,
          effectiveLimit: entitlement.dailyLimit,
          updatedAt: now,
        })
        .where(eq(aiDailyQuotaBuckets.id, lockedBucket.id))
        .returning();

      await tx
        .update(aiUsageLedger)
        .set({
          status: 'CONSUMED',
          failureReason: null,
          tokenEstimate: Math.max(0, Math.round(input.tokenEstimate ?? 0)),
          finalizedAt: now,
          updatedAt: now,
          metadataJson: mergedMeta,
        })
        .where(eq(aiUsageLedger.id, ledger.id));

      consumedUnits = updatedBucket.consumedUnits;
      reservedUnits = updatedBucket.reservedUnits;
    }

    if (internalOptions?.beforeCommitHook) {
      await internalOptions.beforeCommitHook();
    }

    return buildUsageSnapshot({
      consumedUnits,
      reservedUnits,
      entitlement,
      window,
    });
  });
}

/**
 * Atomically releases a RESERVED quota slot when Gemini fails, times out, or returns invalid data,
 * ensuring failed AI requests NEVER permanently consume the user's daily quota.
 */
export async function releaseAiQuotaReservation(input: {
  uid: string;
  reservationToken: string;
  failureReason: string;
  now?: Date;
}): Promise<void> {
  const now = input.now ?? new Date();

  await db.transaction(async (tx) => {
    const [lookupLedger] = await tx
      .select({
        id: aiUsageLedger.id,
        quotaDateUtc: aiUsageLedger.quotaDateUtc,
      })
      .from(aiUsageLedger)
      .where(
        and(
          eq(aiUsageLedger.reservationToken, input.reservationToken),
          eq(aiUsageLedger.profileUid, input.uid)
        )
      )
      .limit(1);

    if (!lookupLedger) return;

    const [lockedBucket] = await tx
      .select()
      .from(aiDailyQuotaBuckets)
      .where(
        and(
          eq(aiDailyQuotaBuckets.profileUid, input.uid),
          eq(aiDailyQuotaBuckets.quotaDateUtc, lookupLedger.quotaDateUtc)
        )
      )
      .for('update');

    const [ledger] = await tx
      .select()
      .from(aiUsageLedger)
      .where(eq(aiUsageLedger.id, lookupLedger.id))
      .for('update');

    if (!lockedBucket || !ledger || ledger.status !== 'RESERVED') {
      return;
    }

    await tx
      .update(aiDailyQuotaBuckets)
      .set({
        reservedUnits: sql`GREATEST(0, ${aiDailyQuotaBuckets.reservedUnits} - ${ledger.units})`,
        updatedAt: now,
      })
      .where(eq(aiDailyQuotaBuckets.id, lockedBucket.id));

    await tx
      .update(aiUsageLedger)
      .set({
        status: 'RELEASED',
        failureReason: input.failureReason.slice(0, 500),
        finalizedAt: now,
        updatedAt: now,
      })
      .where(eq(aiUsageLedger.id, ledger.id));
  });
}

/**
 * Reclaims all expired RESERVED reservations across all users (called on server startup
 * and periodically in the background to recover from restarts or process crashes).
 */
export async function reclaimAllExpiredAiReservations(now: Date = new Date()): Promise<number> {
  const staleBuckets = await db
    .selectDistinct({
      profileUid: aiUsageLedger.profileUid,
      quotaDateUtc: aiUsageLedger.quotaDateUtc,
    })
    .from(aiUsageLedger)
    .where(and(eq(aiUsageLedger.status, 'RESERVED'), lte(aiUsageLedger.expiresAt, now)));

  let reclaimedCount = 0;

  for (const row of staleBuckets) {
    await db.transaction(async (tx) => {
      const [lockedBucket] = await tx
        .select()
        .from(aiDailyQuotaBuckets)
        .where(
          and(
            eq(aiDailyQuotaBuckets.profileUid, row.profileUid),
            eq(aiDailyQuotaBuckets.quotaDateUtc, row.quotaDateUtc)
          )
        )
        .for('update');

      if (!lockedBucket) return;

      const expired = await tx
        .update(aiUsageLedger)
        .set({
          status: 'EXPIRED',
          failureReason: 'Reclaimed expired reservation after timeout or server restart.',
          finalizedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(aiUsageLedger.profileUid, row.profileUid),
            eq(aiUsageLedger.quotaDateUtc, row.quotaDateUtc),
            eq(aiUsageLedger.status, 'RESERVED'),
            lte(aiUsageLedger.expiresAt, now)
          )
        )
        .returning({ id: aiUsageLedger.id });

      reclaimedCount += expired.length;

      const [liveSumRow] = await tx
        .select({
          activeReserved: sql<number>`coalesce(sum(${aiUsageLedger.units}), 0)::int`,
        })
        .from(aiUsageLedger)
        .where(
          and(
            eq(aiUsageLedger.profileUid, row.profileUid),
            eq(aiUsageLedger.quotaDateUtc, row.quotaDateUtc),
            eq(aiUsageLedger.status, 'RESERVED')
          )
        );

      await tx
        .update(aiDailyQuotaBuckets)
        .set({
          reservedUnits: Math.max(0, Number(liveSumRow?.activeReserved ?? 0)),
          updatedAt: now,
        })
        .where(eq(aiDailyQuotaBuckets.id, lockedBucket.id));
    });
  }

  return reclaimedCount;
}

/**
 * Centralized execution wrapper for ALL Gemini-powered endpoints.
 * 1. Atomically reserves quota before calling Gemini (or replays idempotent result without charging).
 * 2. Executes Gemini inside an explicit timeout guard.
 * 3. On success, atomically commits reservation into CONSUMED usage.
 * 4. On any Gemini error, timeout, or post-call failure, atomically releases the reservation.
 */
export async function executeWithAiQuota<T>(params: {
  uid: string;
  endpoint: AiTrackedEndpoint;
  idempotencyKey?: string | null;
  requestPayloadForHash?: unknown;
  units?: number;
  modelName?: string;
  timeoutMs?: number;
  leaseMs?: number;
  metadata?: Record<string, unknown>;
  run: () => Promise<{ data: T; tokenEstimate?: number }>;
  internalOptions?: {
    beforeCommitHook?: () => Promise<void>;
  };
}): Promise<{
  data: T;
  usage: DailyAiUsage;
  reservationToken: string;
  idempotentReplay: boolean;
}> {
  const timeoutMs = Math.max(1_000, Math.min(180_000, params.timeoutMs ?? DEFAULT_AI_REQUEST_TIMEOUT_MS));
  const leaseMs = Math.max(timeoutMs + 15_000, params.leaseMs ?? DEFAULT_AI_RESERVATION_LEASE_MS);
  const requestHash = params.idempotencyKey
    ? hashRequestFingerprint(params.requestPayloadForHash ?? {})
    : null;

  const reservation = await reserveAiQuota<T>({
    uid: params.uid,
    endpoint: params.endpoint,
    units: params.units ?? 1,
    idempotencyKey: params.idempotencyKey,
    requestHash,
    modelName: params.modelName,
    leaseMs,
    metadata: params.metadata,
  });

  // Duplicate retry of an already-completed idempotent request: return cached result without charging again
  if (reservation.replayed) {
    if (reservation.cachedResponse !== undefined) {
      return {
        data: reservation.cachedResponse,
        usage: reservation.usage,
        reservationToken: reservation.reservationToken,
        idempotentReplay: true,
      };
    }
    throw new AiQuotaError(
      409,
      'IDEMPOTENT_REQUEST_ALREADY_COMPLETED',
      'This Idempotency-Key was already processed successfully. Use a new key for a new request.',
      reservation.usage
    );
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const runPromise = params.run();
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new AiRequestTimeoutError(timeoutMs));
      }, timeoutMs);
    });

    const outcome = await Promise.race([runPromise, timeoutPromise]);

    const committedUsage = await commitAiQuotaReservation(
      {
        uid: params.uid,
        reservationToken: reservation.reservationToken,
        tokenEstimate: outcome.tokenEstimate ?? 0,
        cachedResponse: params.idempotencyKey ? outcome.data : undefined,
      },
      params.internalOptions
    );

    return {
      data: outcome.data,
      usage: committedUsage,
      reservationToken: reservation.reservationToken,
      idempotentReplay: false,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'AI invocation failed';
    await releaseAiQuotaReservation({
      uid: params.uid,
      reservationToken: reservation.reservationToken,
      failureReason: reason,
    }).catch((releaseErr) => {
      console.error('Failed to release AI quota reservation after error:', releaseErr);
    });
    throw error;
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}

/**
 * Administrative quota exception management (explicitly server-authorized ADMIN only).
 */
export async function upsertAdminAiQuotaOverride(input: {
  actorUid: string;
  targetUid: string;
  overrideDailyLimit: number | null;
  isUnlimited: boolean;
  reason: string;
  expiresAt?: Date | null;
}) {
  return db.transaction(async (tx) => {
    const [actor] = await tx
      .select({ role: profiles.role })
      .from(profiles)
      .where(eq(profiles.uid, input.actorUid))
      .limit(1);

    if (!actor || actor.role !== 'ADMIN') {
      throw new AiQuotaError(
        403,
        'ADMIN_REQUIRED',
        'Administrator authorization is required to configure AI quota exceptions.'
      );
    }

    const [target] = await tx
      .select({ uid: profiles.uid })
      .from(profiles)
      .where(eq(profiles.uid, input.targetUid))
      .limit(1);

    if (!target) {
      throw new AiQuotaError(404, 'USER_NOT_FOUND', 'Target user profile not found.');
    }

    const now = new Date();
    const shouldDelete = !input.isUnlimited && input.overrideDailyLimit === null;

    if (shouldDelete) {
      await tx.delete(aiQuotaOverrides).where(eq(aiQuotaOverrides.profileUid, input.targetUid));
    } else {
      await tx
        .insert(aiQuotaOverrides)
        .values({
          profileUid: input.targetUid,
          overrideDailyLimit: input.overrideDailyLimit,
          isUnlimited: input.isUnlimited,
          reason: input.reason.trim().slice(0, 300),
          grantedByUid: input.actorUid,
          expiresAt: input.expiresAt ?? null,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: aiQuotaOverrides.profileUid,
          set: {
            overrideDailyLimit: input.overrideDailyLimit,
            isUnlimited: input.isUnlimited,
            reason: input.reason.trim().slice(0, 300),
            grantedByUid: input.actorUid,
            expiresAt: input.expiresAt ?? null,
            updatedAt: now,
          },
        });
    }

    await tx.insert(auditLogs).values({
      actorUid: input.actorUid,
      action: shouldDelete ? 'ADMIN_AI_QUOTA_OVERRIDE_CLEARED' : 'ADMIN_AI_QUOTA_OVERRIDE_UPDATED',
      entityType: 'ai_quota_override',
      entityId: input.targetUid,
      metadata: {
        overrideDailyLimit: input.overrideDailyLimit,
        isUnlimited: input.isUnlimited,
        reason: input.reason,
        expiresAt: input.expiresAt?.toISOString() ?? null,
      },
    });

    const entitlement = await resolveServerAiEntitlement(tx, input.targetUid, now);
    return { entitlement };
  });
}

export async function getAdminAiQuotaOverride(targetUid: string) {
  const [overrideRows, usage] = await Promise.all([
    db
      .select()
      .from(aiQuotaOverrides)
      .where(eq(aiQuotaOverrides.profileUid, targetUid))
      .limit(1),
    getCentralizedDailyAiUsage(targetUid),
  ]);

  return {
    override: overrideRows[0] ?? null,
    usage,
  };
}
