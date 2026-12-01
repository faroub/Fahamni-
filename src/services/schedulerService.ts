import crypto from 'crypto';
import os from 'os';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { schedulerLeases } from '../db/schema.ts';
import { logger, redactSensitiveText } from '../lib/logger.ts';

export const SCHEDULER_INSTANCE_ID = `fahamni-${os.hostname().slice(0, 32)}-${process.pid}-${crypto
  .randomBytes(4)
  .toString('hex')}`;

export type LeaseOwnershipState = 'OWNED' | 'OWNERSHIP_UNCERTAIN' | 'LOST' | 'COMPLETED';

const activeInProcessJobs = new Set<string>();
const activeInProcessPromises = new Set<Promise<unknown>>();
const activeJobControllers = new Map<string, AbortController>();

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

  constructor(jobName: string, instanceId: string, reason?: string) {
    super(
      reason
        ? `Scheduled job "${jobName}" lost distributed lease ownership for instance "${instanceId}": ${reason}`
        : `Scheduled job "${jobName}" lost distributed lease ownership for instance "${instanceId}".`
    );
    this.name = 'SchedulerLeaseLostError';
    this.jobName = jobName;
    this.instanceId = instanceId;
  }
}

export class SchedulerLeaseUncertainError extends Error {
  jobName: string;
  instanceId: string;

  constructor(jobName: string, instanceId: string, reason?: string) {
    super(
      reason
        ? `Scheduled job "${jobName}" cannot verify lease ownership for instance "${instanceId}": ${reason}`
        : `Scheduled job "${jobName}" has uncertain lease ownership for instance "${instanceId}" due to a heartbeat or database failure.`
    );
    this.name = 'SchedulerLeaseUncertainError';
    this.jobName = jobName;
    this.instanceId = instanceId;
  }
}

export class SchedulerShutdownError extends Error {
  jobName: string;
  reason: string;

  constructor(jobName: string, reason = 'shutdown') {
    super(`Scheduled job "${jobName}" was cancelled due to ${reason}.`);
    this.name = 'SchedulerShutdownError';
    this.jobName = jobName;
    this.reason = reason;
  }
}

export function getActiveSchedulerJobCount(): number {
  return activeInProcessJobs.size;
}

export function isSchedulerJobInProcessBusy(jobName: string): boolean {
  return activeInProcessJobs.has(jobName);
}

/**
 * Signals all currently active in-process scheduled jobs to abort cleanly (e.g., during SIGTERM/SIGINT).
 * Returns the number of active jobs notified.
 */
export function abortAllActiveSchedulerJobs(reason = 'graceful_shutdown'): number {
  let count = 0;
  for (const [jobName, controller] of activeJobControllers.entries()) {
    if (!controller.signal.aborted) {
      controller.abort(new SchedulerShutdownError(jobName, reason));
      count += 1;
    }
  }
  return count;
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
  const leaseExpiresAt = new Date(now.getTime() + Math.max(50, params.leaseTtlMs));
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
 * Extends an active distributed lease ONLY if `lockedBy` still matches `instanceId`
 * AND the lease has not already expired (`lease_expires_at > now`).
 * Returns `true` if the lease was renewed, or `false` if ownership was lost or expired.
 */
export async function renewDistributedLease(params: {
  jobName: string;
  leaseTtlMs: number;
  instanceId?: string;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  const instanceId = params.instanceId ?? SCHEDULER_INSTANCE_ID;
  const leaseExpiresAt = new Date(now.getTime() + Math.max(50, params.leaseTtlMs));

  const renewedRows = await db
    .update(schedulerLeases)
    .set({
      leaseExpiresAt,
      updatedAt: now,
    })
    .where(
      and(
        eq(schedulerLeases.jobName, params.jobName),
        eq(schedulerLeases.lockedBy, instanceId),
        sql`${schedulerLeases.leaseExpiresAt} > ${now}`
      )
    )
    .returning({ jobName: schedulerLeases.jobName });

  return renewedRows.length > 0;
}

/**
 * Authoritatively checks in PostgreSQL that `instanceId` still holds an unexpired lease.
 */
export async function verifyDistributedLeaseOwnership(params: {
  jobName: string;
  instanceId?: string;
  now?: Date;
}): Promise<boolean> {
  const now = params.now ?? new Date();
  const instanceId = params.instanceId ?? SCHEDULER_INSTANCE_ID;
  const rows = await db
    .select({ lockedBy: schedulerLeases.lockedBy })
    .from(schedulerLeases)
    .where(
      and(
        eq(schedulerLeases.jobName, params.jobName),
        eq(schedulerLeases.lockedBy, instanceId),
        sql`${schedulerLeases.leaseExpiresAt} > ${now}`
      )
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Conditionally finalizes the distributed lease ONLY if `lockedBy` still matches `instanceId`.
 * Cannot overwrite a newer owner's lease row.
 */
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
  getOwnershipState: () => LeaseOwnershipState;
  /**
   * Synchronous fast-path check. Throws `SchedulerLeaseLostError`, `SchedulerLeaseUncertainError`,
   * `SchedulerJobTimeoutError`, or `SchedulerShutdownError` if lease ownership cannot be guaranteed.
   */
  assertLeaseOwned: () => void;
  /**
   * Authoritatively verifies local ownership state AND checks PostgreSQL before an irreversible step.
   * Transitions to `OWNERSHIP_UNCERTAIN` on DB failure or `LOST` if lease expired/reassigned.
   */
  verifyOwnershipOrThrow: () => Promise<void>;
  /**
   * Guards any irreversible database mutation or external side effect by verifying lease ownership
   * immediately prior to execution.
   */
  runIrreversibleStep: <R>(fn: (signal: AbortSignal) => Promise<R>) => Promise<R>;
  getRenewCount: () => number;
}

export interface SchedulerInternalHooks {
  now?: () => number;
  acquireLease?: typeof tryAcquireDistributedLease;
  renewLease?: typeof renewDistributedLease;
  verifyLease?: typeof verifyDistributedLeaseOwnership;
  finalizeLease?: typeof finalizeDistributedLease;
}

/**
 * Coordinates a scheduled background job across multiple server replicas AND
 * prevents overlapping ticks within the same Node process.
 *
 * Hardened invariants:
 * - Explicit lease ownership state machine (`OWNED` | `OWNERSHIP_UNCERTAIN` | `LOST` | `COMPLETED`).
 * - Heartbeat DB errors immediately move state to `OWNERSHIP_UNCERTAIN` (blocking irreversible steps)
 *   and recover to `OWNED` only upon a subsequent successful renewal before TTL expiry.
 * - Local lease-expiry watchdog guarantees deterministic transition to `LOST` + `AbortSignal` abort
 *   when PostgreSQL is unreachable longer than the lease TTL.
 * - SQL renewals and ownership checks enforce `locked_by = instanceId AND lease_expires_at > now`,
 *   preventing recovered zombies from renewing expired leases.
 * - Finalization is strictly conditional on `locked_by = instanceId` and is skipped if ownership
 *   was already lost, ensuring a worker can never overwrite a newer owner's lease.
 * - If a timed-out task ignores `AbortSignal`, the local slot remains fenced until the task settles
 *   and the distributed lease cooldown is held at least `max(cooldownMs, leaseTtlMs)` so no second
 *   replica can overlap non-idempotent work while the zombie can still attempt commits.
 */
export async function runWithDistributedSchedulerLock<T>(
  options: {
    jobName: string;
    leaseTtlMs: number;
    cooldownMs: number;
    instanceId?: string;
    heartbeatIntervalMs?: number;
    maxExecutionMs?: number;
    signal?: AbortSignal;
    internalHooks?: SchedulerInternalHooks;
  },
  taskFn: (ctx: SchedulerTaskContext) => Promise<T>
): Promise<{
  executed: boolean;
  skippedReason?: 'IN_PROCESS_BUSY' | 'LEASE_HELD_BY_OTHER_REPLICA' | 'SHUTDOWN_IN_PROGRESS';
  ownershipState?: LeaseOwnershipState;
  renewCount?: number;
  result?: T;
}> {
  if (options.signal?.aborted) {
    return { executed: false, skippedReason: 'SHUTDOWN_IN_PROGRESS' };
  }

  if (activeInProcessJobs.has(options.jobName)) {
    return { executed: false, skippedReason: 'IN_PROCESS_BUSY' };
  }

  activeInProcessJobs.add(options.jobName);
  const instanceId = options.instanceId ?? SCHEDULER_INSTANCE_ID;
  const nowMs = options.internalHooks?.now ?? (() => Date.now());
  const acquireLeaseFn = options.internalHooks?.acquireLease ?? tryAcquireDistributedLease;
  const renewLeaseFn = options.internalHooks?.renewLease ?? renewDistributedLease;
  const verifyLeaseFn = options.internalHooks?.verifyLease ?? verifyDistributedLeaseOwnership;
  const finalizeLeaseFn = options.internalHooks?.finalizeLease ?? finalizeDistributedLease;

  const startedAtMs = nowMs();
  const effectiveLeaseTtlMs = Math.max(50, options.leaseTtlMs);
  const heartbeatIntervalMs = Math.max(
    15,
    options.heartbeatIntervalMs ?? Math.floor(effectiveLeaseTtlMs / 3)
  );
  const maxExecutionMs = Math.max(
    effectiveLeaseTtlMs,
    options.maxExecutionMs ?? effectiveLeaseTtlMs * 4
  );

  let taskPromiseForFence: Promise<unknown> | null = null;
  let taskSettled = true;

  const executionPromise = (async () => {
    const acquiredAtMs = nowMs();
    const acquired = await acquireLeaseFn({
      jobName: options.jobName,
      leaseTtlMs: effectiveLeaseTtlMs,
      instanceId,
      now: new Date(acquiredAtMs),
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
    activeJobControllers.set(options.jobName, abortController);

    let ownershipState: LeaseOwnershipState = 'OWNED';
    let leaseExpiresAtMs = acquiredAtMs + effectiveLeaseTtlMs;
    let ownershipLostByExternalOrExpiry = false;
    let renewCount = 0;
    let heartbeatInFlight = false;
    let leaseExpiryTimer: NodeJS.Timeout | null = null;
    let deadlineTimer: NodeJS.Timeout | null = null;

    let rejectCancelRace!: (err: Error) => void;
    const cancelRacePromise = new Promise<never>((_, reject) => {
      rejectCancelRace = reject;
    });
    // Prevent unhandled rejections if cancelRacePromise rejects after task already finished
    cancelRacePromise.catch(() => {});

    const markLostAndAbort = (reason: string, externalOrExpiry: boolean) => {
      if (ownershipState === 'COMPLETED') return;
      ownershipState = 'LOST';
      if (externalOrExpiry) {
        ownershipLostByExternalOrExpiry = true;
      }
      const lostErr = new SchedulerLeaseLostError(options.jobName, instanceId, reason);
      if (!abortController.signal.aborted) {
        abortController.abort(lostErr);
      }
      rejectCancelRace(lostErr);
    };

    const scheduleLeaseExpiryWatchdog = () => {
      if (leaseExpiryTimer) {
        clearTimeout(leaseExpiryTimer);
        leaseExpiryTimer = null;
      }
      if (ownershipState === 'COMPLETED' || ownershipState === 'LOST') {
        return;
      }
      const remainingMs = Math.max(1, leaseExpiresAtMs - nowMs());
      leaseExpiryTimer = setTimeout(() => {
        if (ownershipState !== 'COMPLETED' && ownershipState !== 'LOST') {
          if (nowMs() >= leaseExpiresAtMs) {
            logger.warn('scheduler_lease_ttl_expired_locally', {
              jobName: options.jobName,
              instanceId,
              previousState: ownershipState,
            });
            markLostAndAbort('local lease TTL expired before renewal succeeded', true);
          } else {
            scheduleLeaseExpiryWatchdog();
          }
        }
      }, remainingMs);
      leaseExpiryTimer.unref?.();
    };

    scheduleLeaseExpiryWatchdog();

    const onExternalAbort = () => {
      if (ownershipState === 'COMPLETED') return;
      const shutdownErr = new SchedulerShutdownError(
        options.jobName,
        typeof options.signal?.reason === 'string' ? options.signal.reason : 'external_abort'
      );
      ownershipState = 'LOST';
      if (!abortController.signal.aborted) {
        abortController.abort(shutdownErr);
      }
      rejectCancelRace(shutdownErr);
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onExternalAbort();
      } else {
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const onControllerAbort = () => {
      if (ownershipState === 'COMPLETED') return;
      const reason = abortController.signal.reason;
      if (reason instanceof SchedulerShutdownError) {
        ownershipState = 'LOST';
        rejectCancelRace(reason);
      }
    };
    abortController.signal.addEventListener('abort', onControllerAbort, { once: true });

    const heartbeatTimer = setInterval(() => {
      if (
        heartbeatInFlight ||
        abortController.signal.aborted ||
        ownershipState === 'LOST' ||
        ownershipState === 'COMPLETED'
      ) {
        return;
      }

      const tickNowMs = nowMs();
      if (tickNowMs >= leaseExpiresAtMs) {
        markLostAndAbort('lease TTL elapsed prior to heartbeat renewal', true);
        return;
      }

      heartbeatInFlight = true;
      void renewLeaseFn({
        jobName: options.jobName,
        leaseTtlMs: effectiveLeaseTtlMs,
        instanceId,
        now: new Date(tickNowMs),
      })
        .then((renewed) => {
          if (ownershipState === 'COMPLETED' || ownershipState === 'LOST') {
            return;
          }
          if (renewed) {
            renewCount += 1;
            ownershipState = 'OWNED';
            leaseExpiresAtMs = tickNowMs + effectiveLeaseTtlMs;
            scheduleLeaseExpiryWatchdog();
          } else {
            markLostAndAbort('lease renewal rejected because lease expired or was reassigned', true);
          }
        })
        .catch((err) => {
          if (ownershipState === 'COMPLETED' || ownershipState === 'LOST') {
            return;
          }
          logger.warn('scheduler_lease_heartbeat_error', {
            jobName: options.jobName,
            instanceId,
            error: err,
          });
          if (nowMs() >= leaseExpiresAtMs) {
            markLostAndAbort('database unavailable past lease TTL', true);
          } else {
            ownershipState = 'OWNERSHIP_UNCERTAIN';
          }
        })
        .finally(() => {
          heartbeatInFlight = false;
        });
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();

    deadlineTimer = setTimeout(() => {
      if (ownershipState === 'COMPLETED') return;
      const timeoutErr = new SchedulerJobTimeoutError(options.jobName, maxExecutionMs);
      ownershipState = 'LOST';
      if (!abortController.signal.aborted) {
        abortController.abort(timeoutErr);
      }
      rejectCancelRace(timeoutErr);
    }, maxExecutionMs);
    deadlineTimer.unref?.();

    const assertLeaseOwned = () => {
      if (ownershipState === 'COMPLETED') {
        return;
      }
      if (ownershipState === 'LOST') {
        const reason = abortController.signal.reason;
        if (
          reason instanceof SchedulerJobTimeoutError ||
          reason instanceof SchedulerShutdownError ||
          reason instanceof SchedulerLeaseLostError
        ) {
          throw reason;
        }
        throw new SchedulerLeaseLostError(options.jobName, instanceId);
      }
      if (nowMs() >= leaseExpiresAtMs) {
        markLostAndAbort('lease TTL elapsed before work step', true);
        throw new SchedulerLeaseLostError(
          options.jobName,
          instanceId,
          'lease TTL elapsed before work step'
        );
      }
      if (ownershipState === 'OWNERSHIP_UNCERTAIN') {
        throw new SchedulerLeaseUncertainError(options.jobName, instanceId);
      }
      if (abortController.signal.aborted) {
        const reason = abortController.signal.reason;
        throw reason instanceof Error ? reason : new SchedulerShutdownError(options.jobName);
      }
    };

    const verifyOwnershipOrThrow = async (): Promise<void> => {
      assertLeaseOwned();
      const checkNowMs = nowMs();
      let dbOwned: boolean;
      try {
        dbOwned = await verifyLeaseFn({
          jobName: options.jobName,
          instanceId,
          now: new Date(checkNowMs),
        });
      } catch (err) {
        if (nowMs() >= leaseExpiresAtMs) {
          markLostAndAbort('database unreachable past lease TTL during ownership check', true);
          throw new SchedulerLeaseLostError(
            options.jobName,
            instanceId,
            'database unreachable past lease TTL during ownership check'
          );
        }
        ownershipState = 'OWNERSHIP_UNCERTAIN';
        throw new SchedulerLeaseUncertainError(
          options.jobName,
          instanceId,
          err instanceof Error ? err.message : 'database error during ownership verification'
        );
      }

      if (!dbOwned) {
        markLostAndAbort('authoritative database check confirmed lease is no longer owned', true);
        throw new SchedulerLeaseLostError(
          options.jobName,
          instanceId,
          'authoritative database check confirmed lease is no longer owned'
        );
      }

      assertLeaseOwned();
    };

    const ctx: SchedulerTaskContext = {
      signal: abortController.signal,
      getOwnershipState: () => ownershipState,
      assertLeaseOwned,
      verifyOwnershipOrThrow,
      runIrreversibleStep: async <R>(fn: (signal: AbortSignal) => Promise<R>): Promise<R> => {
        await verifyOwnershipOrThrow();
        return fn(abortController.signal);
      },
      getRenewCount: () => renewCount,
    };

    try {
      taskSettled = false;
      const taskPromise = Promise.resolve()
        .then(() => taskFn(ctx))
        .finally(() => {
          taskSettled = true;
        });
      taskPromiseForFence = taskPromise;
      // Prevent unhandledRejection if cancelRacePromise wins before taskPromise rejects
      taskPromise.catch(() => {});

      const result = await Promise.race([taskPromise, cancelRacePromise]);

      // Final pre-completion ownership check
      assertLeaseOwned();

      const finalized = await finalizeLeaseFn({
        jobName: options.jobName,
        instanceId,
        cooldownMs: options.cooldownMs,
        status: 'SUCCEEDED',
        now: new Date(nowMs()),
      });

      if (!finalized) {
        ownershipState = 'LOST';
        ownershipLostByExternalOrExpiry = true;
        throw new SchedulerLeaseLostError(
          options.jobName,
          instanceId,
          'conditional lease finalization failed because another replica took ownership'
        );
      }

      ownershipState = 'COMPLETED';

      logger.info('scheduler_job_completed', {
        jobName: options.jobName,
        instanceId,
        durationMs: nowMs() - startedAtMs,
        renewCount,
        ownershipState,
      });
      return { executed: true as const, ownershipState, renewCount, result };
    } catch (err) {
      const effectiveErr = err instanceof Error ? err : new Error(String(err));

      if (ownershipState !== 'COMPLETED') {
        ownershipState = 'LOST';
      }
      if (!abortController.signal.aborted) {
        abortController.abort(effectiveErr);
      }

      // Only attempt conditional lease finalization if we still believe we own the row
      // (i.e. failure was NOT caused by losing ownership to another replica / TTL expiry).
      if (!ownershipLostByExternalOrExpiry) {
        const failureCooldownMs = taskSettled
          ? Math.min(options.cooldownMs, 15_000)
          : Math.max(options.cooldownMs, effectiveLeaseTtlMs);

        await finalizeLeaseFn({
          jobName: options.jobName,
          instanceId,
          cooldownMs: failureCooldownMs,
          status: 'FAILED',
          errorMessage: effectiveErr.message,
          now: new Date(nowMs()),
        }).catch(() => undefined);
      }

      logger.error('scheduler_job_failed', {
        jobName: options.jobName,
        instanceId,
        durationMs: nowMs() - startedAtMs,
        renewCount,
        ownershipState,
        taskSettled,
        error: effectiveErr,
      });
      throw effectiveErr;
    } finally {
      clearInterval(heartbeatTimer);
      if (leaseExpiryTimer) clearTimeout(leaseExpiryTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (options.signal) {
        options.signal.removeEventListener('abort', onExternalAbort);
      }
      abortController.signal.removeEventListener('abort', onControllerAbort);
      if (activeJobControllers.get(options.jobName) === abortController) {
        activeJobControllers.delete(options.jobName);
      }
    }
  })();

  activeInProcessPromises.add(executionPromise);
  try {
    return await executionPromise;
  } finally {
    activeInProcessPromises.delete(executionPromise);
    const pendingTask = taskPromiseForFence as Promise<T> | null;
    if (taskSettled || !pendingTask) {
      activeInProcessJobs.delete(options.jobName);
    } else {
      // Uncooperative task ignored AbortSignal: keep local job slot fenced until it settles
      void pendingTask
        .finally(() => {
          activeInProcessJobs.delete(options.jobName);
        })
        .catch(() => {});
    }
  }
}
