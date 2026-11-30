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

export async function tryAcquireDistributedLease(params: {
  jobName: string;
  leaseTtlMs: number;
  instanceId?: string;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  const leaseExpiresAt = new Date(now.getTime() + Math.max(5_000, params.leaseTtlMs));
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

export async function finalizeDistributedLease(params: {
  jobName: string;
  instanceId?: string;
  cooldownMs: number;
  status: 'SUCCEEDED' | 'FAILED';
  errorMessage?: string | null;
  now?: Date;
}): Promise<void> {
  const now = params.now ?? new Date();
  const instanceId = params.instanceId ?? SCHEDULER_INSTANCE_ID;
  const nextEligibleAt = new Date(now.getTime() + Math.max(0, params.cooldownMs));

  await db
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
    .where(and(eq(schedulerLeases.jobName, params.jobName), eq(schedulerLeases.lockedBy, instanceId)));
}

/**
 * Coordinates a scheduled background job across multiple server replicas AND
 * prevents overlapping ticks within the same Node process.
 *
 * - In-process single-flight set guarantees local timer ticks never overlap.
 * - PostgreSQL atomic row lease (`scheduler_leases`) guarantees at most ONE
 *   replica executes the job during the lease/cooldown window.
 */
export async function runWithDistributedSchedulerLock<T>(
  options: {
    jobName: string;
    leaseTtlMs: number;
    cooldownMs: number;
    instanceId?: string;
  },
  taskFn: () => Promise<T>
): Promise<{ executed: boolean; skippedReason?: 'IN_PROCESS_BUSY' | 'LEASE_HELD_BY_OTHER_REPLICA'; result?: T }> {
  if (activeInProcessJobs.has(options.jobName)) {
    return { executed: false, skippedReason: 'IN_PROCESS_BUSY' };
  }

  activeInProcessJobs.add(options.jobName);
  const instanceId = options.instanceId ?? SCHEDULER_INSTANCE_ID;
  const startedAtMs = Date.now();

  try {
    const acquired = await tryAcquireDistributedLease({
      jobName: options.jobName,
      leaseTtlMs: options.leaseTtlMs,
      instanceId,
    });

    if (!acquired) {
      logger.debug('scheduler_job_skipped', {
        jobName: options.jobName,
        reason: 'LEASE_HELD_BY_OTHER_REPLICA',
        instanceId,
      });
      return { executed: false, skippedReason: 'LEASE_HELD_BY_OTHER_REPLICA' };
    }

    try {
      const result = await taskFn();
      await finalizeDistributedLease({
        jobName: options.jobName,
        instanceId,
        cooldownMs: options.cooldownMs,
        status: 'SUCCEEDED',
      });
      logger.info('scheduler_job_completed', {
        jobName: options.jobName,
        instanceId,
        durationMs: Date.now() - startedAtMs,
      });
      return { executed: true, result };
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
        error: err,
      });
      throw err;
    }
  } finally {
    activeInProcessJobs.delete(options.jobName);
  }
}
