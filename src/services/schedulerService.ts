import crypto from 'crypto';
import os from 'os';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { schedulerLeases } from '../db/schema.ts';
import { logger, redactSensitiveText } from '../lib/logger.ts';

export const SCHEDULER_INSTANCE_ID = `fahamni-${os.hostname().slice(0, 32)}-${process.pid}-${crypto
  .randomBytes(4)
  .toString('hex')}`;

const activeInProcessJobs = new Set<string>();
const activeInProcessPromises = new Set<Promise<unknown>>();

export class SchedulerJobTimeoutError extends Error {
  jobName: string;
  maxExecutionMs: number;

  constructor(jobName: string, maxExecutionMs: number) {
    super(`Scheduled job "${jobName}" exceeded execution deadline (${maxExecutionMs}ms).`);
    this.name = 'SchedulerJobTimeoutError';
    this.jobName = jobName;
    this.maxExecutionMs = maxExecutionMs;
  }
}

export class SchedulerLeaseLostError extends Error {
  jobName: string;
  instanceId: string;

  constructor(jobName: string, instanceId: string) {
    super(`Scheduled job "${jobName}" lost distributed lease ownership for instance "${instanceId}".`);
    this.name = 'SchedulerLeaseLostError';
    this.jobName = jobName;
    this.instanceId = instanceId;
  }
}

export function getActiveSchedulerJobCount(): number {
  return activeInProcessJobs.size;
}

export async function waitForActiveSchedulerJobs(timeoutMs = 5_000): Promise<boolean> {
  if (activeInProcessPromises.size === 0) return true;
  const pending = Array.from(activeInProcessPromises);
  let timer: NodeJS.Timeout | null = null;
  try {
    const result = await Promise.race([
      Promise.allSettled(pending).then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(50, timeoutMs));
        timer.unref?.();
      }),
    ]);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function tryAcquireDistributedLease(params: {
  jobName: string;
  leaseTtlMs: number;
  instanceId?: string;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  const leaseExpiresAt = new Date(now.getTime() + Math.max(500, params.leaseTtlMs));
  const instanceId = params.instanceId ?? SCHEDULER_INSTANCE_ID;

  const acquiredRows = await db
    .insert(schedulerLeases)
    .values({
      jobName: params.jobName,
      lockedBy: instanceId,
      leaseExpiresAt,
      lastStartedAt: now,
      lastStatus: 'RUNNING',
      lastError: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: schedulerLeases.jobName,
      set: {
        lockedBy: instanceId,
        leaseExpiresAt,
        lastStartedAt: now,
        lastStatus: 'RUNNING',
        lastError: null,
        updatedAt: now,
      },
      where: sql`${schedulerLeases.leaseExpiresAt} <= ${now}`,
    })
    .returning({ jobName: schedulerLeases.jobName });

  return acquiredRows.length > 0;
}

/**
 * Extends an active distributed lease ONLY if `lockedBy` still matches `instanceId`.
 * Returns `true` if the lease was renewed, or `false` if ownership was lost.
 */
export async function renewDistributedLease(params: {
  jobName: string;
  leaseTtlMs: number;
  instanceId?: string;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  const instanceId = params.instanceId ?? SCHEDULER_INSTANCE_ID;
  const leaseExpiresAt = new Date(now.getTime() + Math.max(500, params.leaseTtlMs));

  const renewedRows = await db
    .update(schedulerLeases)
    .set({
      leaseExpiresAt,
      updatedAt: now,
    })
    .where(and(eq(schedulerLeases.jobName, params.jobName), eq(schedulerLeases.lockedBy, instanceId)))
    .returning({ jobName: schedulerLeases.jobName });

  return renewedRows.length > 0;
}

export async function verifyDistributedLeaseOwnership(params: {
  jobName: string;
  instanceId?: string;
}): Promise<boolean> {
  const instanceId = params.instanceId ?? SCHEDULER_INSTANCE_ID;
  const rows = await db
    .select({ lockedBy: schedulerLeases.lockedBy })
    .from(schedulerLeases)
    .where(and(eq(schedulerLeases.jobName, params.jobName), eq(schedulerLeases.lockedBy, instanceId)))
    .limit(1);
  return rows.length > 0;
}

export async function finalizeDistributedLease(params: {
  jobName: string;
  instanceId?: string;
  cooldownMs: number;
  status: 'SUCCEEDED' | 'FAILED';
  errorMessage?: string | null;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  const instanceId = params.instanceId ?? SCHEDULER_INSTANCE_ID;
  const nextEligibleAt = new Date(now.getTime() + Math.max(0, params.cooldownMs));

  const updated = await db
    .update(schedulerLeases)
    .set({
      leaseExpiresAt: nextEligibleAt,
      lastCompletedAt: now,
      lastStatus: params.status,
      lastError: params.errorMessage ? redactSensitiveText(params.errorMessage).slice(0, 300) : null,
      runCount:
        params.status === 'SUCCEEDED'
          ? sql`${schedulerLeases.runCount} + 1`
          : schedulerLeases.runCount,
      updatedAt: now,
    })
    .where(and(eq(schedulerLeases.jobName, params.jobName), eq(schedulerLeases.lockedBy, instanceId)))
    .returning({ jobName: schedulerLeases.jobName });

  return updated.length > 0;
}

export interface SchedulerTaskContext {
  signal: AbortSignal;
  assertLeaseOwned: () => void;
  getRenewCount: () => number;
}

/**
 * Coordinates a scheduled background job across multiple server replicas AND
 * prevents overlapping ticks within the same Node process.
 *
 * - In-process single-flight set guarantees local timer ticks never overlap.
 * - PostgreSQL atomic row lease (`scheduler_leases`) guarantees at most ONE
 *   replica executes the job during the lease/cooldown window.
 * - Periodic lease heartbeat renewal prevents a longer-running job from having
 *   its lease expire mid-flight while the worker is still healthy.
 * - Hard execution deadline (`maxExecutionMs`) prevents hung jobs from holding
 *   a lease indefinitely.
 */
export async function runWithDistributedSchedulerLock<T>(
  options: {
    jobName: string;
    leaseTtlMs: number;
    cooldownMs: number;
    instanceId?: string;
    heartbeatIntervalMs?: number;
    maxExecutionMs?: number;
  },
  taskFn: (ctx: SchedulerTaskContext) => Promise<T>
): Promise<{
  executed: boolean;
  skippedReason?: 'IN_PROCESS_BUSY' | 'LEASE_HELD_BY_OTHER_REPLICA';
  renewCount?: number;
  result?: T;
}> {
  if (activeInProcessJobs.has(options.jobName)) {
    return { executed: false, skippedReason: 'IN_PROCESS_BUSY' };
  }

  activeInProcessJobs.add(options.jobName);
  const instanceId = options.instanceId ?? SCHEDULER_INSTANCE_ID;
  const startedAtMs = Date.now();
  const effectiveLeaseTtlMs = Math.max(500, options.leaseTtlMs);
  const heartbeatIntervalMs = Math.max(
    100,
    options.heartbeatIntervalMs ?? Math.floor(effectiveLeaseTtlMs / 3)
  );
  const maxExecutionMs = Math.max(
    effectiveLeaseTtlMs,
    options.maxExecutionMs ?? effectiveLeaseTtlMs * 4
  );

  const executionPromise = (async () => {
    const acquired = await tryAcquireDistributedLease({
      jobName: options.jobName,
      leaseTtlMs: effectiveLeaseTtlMs,
      instanceId,
    });

    if (!acquired) {
      logger.debug('scheduler_job_skipped', {
        jobName: options.jobName,
        reason: 'LEASE_HELD_BY_OTHER_REPLICA',
        instanceId,
      });
      return { executed: false as const, skippedReason: 'LEASE_HELD_BY_OTHER_REPLICA' as const };
    }

    const abortController = new AbortController();
    let leaseOwnershipLost = false;
    let renewCount = 0;
    let heartbeatInFlight = false;

    const heartbeatTimer = setInterval(() => {
      if (heartbeatInFlight || abortController.signal.aborted) return;
      heartbeatInFlight = true;
      void renewDistributedLease({
        jobName: options.jobName,
        leaseTtlMs: effectiveLeaseTtlMs,
        instanceId,
      })
        .then((renewed) => {
          if (renewed) {
            renewCount += 1;
          } else {
            leaseOwnershipLost = true;
            abortController.abort(new SchedulerLeaseLostError(options.jobName, instanceId));
          }
        })
        .catch((err) => {
          logger.warn('scheduler_lease_heartbeat_error', {
            jobName: options.jobName,
            instanceId,
            error: err,
          });
        })
        .finally(() => {
          heartbeatInFlight = false;
        });
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();

    let deadlineTimer: NodeJS.Timeout | null = null;
    const deadlinePromise = new Promise<never>((_, reject) => {
      deadlineTimer = setTimeout(() => {
        const timeoutErr = new SchedulerJobTimeoutError(options.jobName, maxExecutionMs);
        abortController.abort(timeoutErr);
        reject(timeoutErr);
      }, maxExecutionMs);
      deadlineTimer.unref?.();
    });

    const ctx: SchedulerTaskContext = {
      signal: abortController.signal,
      assertLeaseOwned: () => {
        if (leaseOwnershipLost) {
          throw new SchedulerLeaseLostError(options.jobName, instanceId);
        }
      },
      getRenewCount: () => renewCount,
    };

    try {
      const result = await Promise.race([taskFn(ctx), deadlinePromise]);

      if (leaseOwnershipLost) {
        throw new SchedulerLeaseLostError(options.jobName, instanceId);
      }

      const finalized = await finalizeDistributedLease({
        jobName: options.jobName,
        instanceId,
        cooldownMs: options.cooldownMs,
        status: 'SUCCEEDED',
      });

      if (!finalized) {
        throw new SchedulerLeaseLostError(options.jobName, instanceId);
      }

      logger.info('scheduler_job_completed', {
        jobName: options.jobName,
        instanceId,
        durationMs: Date.now() - startedAtMs,
        renewCount,
      });
      return { executed: true as const, renewCount, result };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await finalizeDistributedLease({
        jobName: options.jobName,
        instanceId,
        cooldownMs: Math.min(options.cooldownMs, 15_000),
        status: 'FAILED',
        errorMessage: msg,
      }).catch(() => undefined);
      logger.error('scheduler_job_failed', {
        jobName: options.jobName,
        instanceId,
        durationMs: Date.now() - startedAtMs,
        renewCount,
        error: err,
      });
      throw err;
    } finally {
      clearInterval(heartbeatTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
    }
  })();

  activeInProcessPromises.add(executionPromise);
  try {
    return await executionPromise;
  } finally {
    activeInProcessPromises.delete(executionPromise);
    activeInProcessJobs.delete(options.jobName);
  }
}
