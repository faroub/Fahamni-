import crypto from 'node:crypto';
import type { Response } from 'express';
import { sql } from 'drizzle-orm';
import { createDedicatedPgClient, db } from '../db/index.ts';
import {
  type DailyStudyGoalSnapshot,
  getDailyStudyGoalSnapshot,
} from '../db/dashboard.ts';
import { logger } from '../lib/logger.ts';

export const DAILY_GOAL_NOTIFY_CHANNEL = 'fahamni_daily_goal_updates';
const MAX_STREAMS_PER_USER = 10;
const SEEN_EVENT_TTL_MS = 60_000;
const MAX_SEEN_EVENTS = 2_000;
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 15_000;
const DEFAULT_KEEPALIVE_INTERVAL_MS = 4 * 60 * 1000;

function isTransientIdleDisconnectError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const errObj = err as { code?: unknown; message?: unknown };
  const code = typeof errObj.code === 'string' ? errObj.code : '';
  const msg = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';
  return (
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === '57P01' ||
    msg.includes('connection terminated unexpectedly') ||
    msg.includes('connection terminated')
  );
}

export type PgListenEventName = 'notification' | 'error' | 'end';

export interface PgListenClientLike {
  connect: () => Promise<unknown>;
  query: (text: string, values?: unknown[]) => Promise<unknown>;
  end: () => Promise<unknown>;
  on: (event: PgListenEventName, listener: (...args: any[]) => void) => unknown;
  off?: (event: PgListenEventName, listener: (...args: any[]) => void) => unknown;
  removeListener?: (event: PgListenEventName, listener: (...args: any[]) => void) => unknown;
}

export interface StudyGoalSseHubOptions {
  instanceId?: string;
  channel?: string;
  createListenClient?: () => PgListenClientLike;
  publishNotify?: (channel: string, payload: string) => Promise<void>;
  fetchSnapshot?: (uid: string) => Promise<DailyStudyGoalSnapshot>;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  keepaliveIntervalMs?: number;
  enableAutoListener?: boolean;
}

interface DailyGoalSignalPayload {
  v: 1;
  eventId: string;
  originInstanceId: string;
  recipientTag: string;
}

/**
 * Produces an opaque, non-reversible routing tag for a user's UID so raw user
 * identifiers and sensitive study data are never transmitted over PostgreSQL
 * NOTIFY channels.
 */
export function computeOpaqueRecipientTag(uid: string): string {
  return crypto
    .createHash('sha256')
    .update(`fahamni:daily-goal-sse:v1:${uid}`)
    .digest('hex')
    .slice(0, 32);
}

function removeClientListener(
  client: PgListenClientLike,
  event: PgListenEventName,
  listener: (...args: any[]) => void
) {
  if (typeof client.off === 'function') {
    client.off(event, listener);
  } else if (typeof client.removeListener === 'function') {
    client.removeListener(event, listener);
  }
}

export class StudyGoalSseHub {
  readonly instanceId: string;
  readonly channel: string;
  private readonly createListenClient: () => PgListenClientLike;
  private readonly publishNotify: (channel: string, payload: string) => Promise<void>;
  private readonly fetchSnapshot: (uid: string) => Promise<DailyStudyGoalSnapshot>;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly keepaliveIntervalMs: number;
  private readonly enableAutoListener: boolean;

  private readonly streamsByUid = new Map<string, Set<Response>>();
  private readonly uidsByTag = new Map<string, Set<string>>();
  private readonly seenEvents = new Map<string, number>();
  private readonly reconcilingUids = new Set<string>();
  private readonly pendingReconcileUids = new Set<string>();

  private listenClient: PgListenClientLike | null = null;
  private listenerConnected = false;
  private listenerStarting: Promise<boolean> | null = null;
  private hadConnectedOnce = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private shuttingDown = false;
  private listenerEpoch = 0;

  // Bound listener references for clean teardown without leaks
  private activeOnNotification: ((msg: { channel?: string; payload?: string }) => void) | null = null;
  private activeOnError: ((err: unknown) => void) | null = null;
  private activeOnEnd: (() => void) | null = null;

  constructor(options: StudyGoalSseHubOptions = {}) {
    this.instanceId = options.instanceId ?? `sse-${crypto.randomUUID().slice(0, 12)}`;
    const candidateChannel = options.channel ?? DAILY_GOAL_NOTIFY_CHANNEL;
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(candidateChannel)) {
      throw new Error(`Invalid PostgreSQL NOTIFY channel identifier: ${candidateChannel}`);
    }
    this.channel = candidateChannel;
    this.createListenClient = options.createListenClient ?? (() => createDedicatedPgClient());
    this.publishNotify =
      options.publishNotify ??
      (async (ch: string, payload: string) => {
        await db.execute(sql`SELECT pg_notify(${ch}, ${payload})`);
      });
    this.fetchSnapshot = options.fetchSnapshot ?? ((uid: string) => getDailyStudyGoalSnapshot(uid));
    this.reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
    this.reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? DEFAULT_KEEPALIVE_INTERVAL_MS;
    this.enableAutoListener = options.enableAutoListener ?? true;
  }

  isListenerConnected(): boolean {
    return this.listenerConnected;
  }

  getActiveStreamCount(): number {
    let total = 0;
    for (const set of this.streamsByUid.values()) {
      total += set.size;
    }
    return total;
  }

  getActiveUserCount(): number {
    return this.streamsByUid.size;
  }

  registerStream(uid: string, res: Response): () => void {
    if (this.shuttingDown) {
      try {
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      } catch {
        // Ignore already-closed response
      }
      return () => {};
    }

    let listeners = this.streamsByUid.get(uid);
    if (!listeners) {
      listeners = new Set();
      this.streamsByUid.set(uid, listeners);
    }

    if (listeners.size >= MAX_STREAMS_PER_USER) {
      const oldest = listeners.values().next().value;
      if (oldest) {
        listeners.delete(oldest);
        try {
          if (!oldest.writableEnded && !oldest.destroyed) {
            oldest.end();
          }
        } catch {
          // Ignore already-closed response
        }
      }
    }

    listeners.add(res);

    const tag = computeOpaqueRecipientTag(uid);
    let taggedUids = this.uidsByTag.get(tag);
    if (!taggedUids) {
      taggedUids = new Set();
      this.uidsByTag.set(tag, taggedUids);
    }
    taggedUids.add(uid);

    if (this.enableAutoListener && !this.listenerConnected && !this.listenerStarting) {
      void this.startListener();
    }

    return () => {
      const set = this.streamsByUid.get(uid);
      if (!set) return;
      set.delete(res);
      if (set.size === 0) {
        this.streamsByUid.delete(uid);
        const tagSet = this.uidsByTag.get(tag);
        if (tagSet) {
          tagSet.delete(uid);
          if (tagSet.size === 0) {
            this.uidsByTag.delete(tag);
          }
        }
      }
    };
  }

  /**
   * Starts (or ensures) the dedicated PostgreSQL LISTEN connection.
   * Safe to invoke multiple times; concurrent callers share the in-flight promise.
   */
  async startListener(): Promise<boolean> {
    if (this.shuttingDown) return false;
    if (this.listenerConnected && this.listenClient) return true;
    if (this.listenerStarting) return this.listenerStarting;

    this.listenerStarting = this.connectAndListenInternal().finally(() => {
      this.listenerStarting = null;
    });
    return this.listenerStarting;
  }

  private async connectAndListenInternal(): Promise<boolean> {
    if (this.shuttingDown) return false;
    this.clearReconnectTimer();

    const myEpoch = this.listenerEpoch;
    const isReconnection = this.hadConnectedOnce;
    const client = this.createListenClient();

    const onNotification = (msg: { channel?: string; payload?: string }) => {
      if (msg?.channel !== this.channel || typeof msg.payload !== 'string') return;
      void this.handleIncomingSignalPayload(msg.payload);
    };

    const onError = (err: unknown) => {
      if (this.shuttingDown || myEpoch !== this.listenerEpoch) return;
      if (isTransientIdleDisconnectError(err)) {
        logger.info('study_goal_sse_pg_listener_reconnecting', {
          instanceId: this.instanceId,
          reason: 'idle_connection_terminated',
        });
      } else {
        logger.warn('study_goal_sse_pg_listener_error', {
          instanceId: this.instanceId,
          error: err,
        });
      }
      this.handleListenerDisconnect(client);
    };

    const onEnd = () => {
      if (this.shuttingDown || myEpoch !== this.listenerEpoch) return;
      this.handleListenerDisconnect(client);
    };

    client.on('notification', onNotification);
    client.on('error', onError);
    client.on('end', onEnd);

    try {
      await client.connect();
      if (this.shuttingDown || myEpoch !== this.listenerEpoch) {
        this.detachAndCloseClient(client, onNotification, onError, onEnd);
        return false;
      }

      // Channel identifier is validated strictly against /^[a-z_][a-z0-9_]{0,62}$/ in constructor
      await client.query(`LISTEN "${this.channel}"`);
      if (this.shuttingDown || myEpoch !== this.listenerEpoch) {
        await client.query(`UNLISTEN "${this.channel}"`).catch(() => {});
        this.detachAndCloseClient(client, onNotification, onError, onEnd);
        return false;
      }

      this.listenClient = client;
      this.activeOnNotification = onNotification;
      this.activeOnError = onError;
      this.activeOnEnd = onEnd;
      this.listenerConnected = true;
      this.hadConnectedOnce = true;
      this.reconnectAttempts = 0;
      this.startKeepaliveTimer(client, myEpoch);

      // After a listener disconnect/reconnect, reconcile every locally connected user
      // from PostgreSQL so any notifications lost during the outage are recovered cleanly.
      if (isReconnection && this.streamsByUid.size > 0) {
        logger.info('study_goal_sse_pg_listener_reconnected_reconciling', {
          instanceId: this.instanceId,
          activeUsers: this.streamsByUid.size,
        });
        await this.reconcileAllLocalUsers();
      }

      return true;
    } catch (err) {
      this.detachAndCloseClient(client, onNotification, onError, onEnd);
      if (!this.shuttingDown) {
        logger.warn('study_goal_sse_pg_listener_connect_failed', {
          instanceId: this.instanceId,
          attempt: this.reconnectAttempts + 1,
          error: err,
        });
        this.scheduleReconnect();
      }
      return false;
    }
  }

  private detachAndCloseClient(
    client: PgListenClientLike,
    onNotification: ((msg: { channel?: string; payload?: string }) => void) | null,
    onError: ((err: unknown) => void) | null,
    onEnd: (() => void) | null
  ) {
    if (onNotification) removeClientListener(client, 'notification', onNotification);
    if (onError) removeClientListener(client, 'error', onError);
    if (onEnd) removeClientListener(client, 'end', onEnd);
    void client.end().catch(() => {});
  }

  private handleListenerDisconnect(disconnectedClient: PgListenClientLike) {
    if (this.listenClient === disconnectedClient) {
      this.clearKeepaliveTimer();
      const onNotif = this.activeOnNotification;
      const onErr = this.activeOnError;
      const onEnd = this.activeOnEnd;
      this.listenClient = null;
      this.activeOnNotification = null;
      this.activeOnError = null;
      this.activeOnEnd = null;
      this.listenerConnected = false;
      this.detachAndCloseClient(disconnectedClient, onNotif, onErr, onEnd);
    }
    if (!this.shuttingDown) {
      this.scheduleReconnect();
    }
  }

  private clearKeepaliveTimer() {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private startKeepaliveTimer(client: PgListenClientLike, epoch: number) {
    this.clearKeepaliveTimer();
    if (this.keepaliveIntervalMs <= 0) return;

    this.keepaliveTimer = setInterval(() => {
      if (
        this.shuttingDown ||
        epoch !== this.listenerEpoch ||
        this.listenClient !== client ||
        !this.listenerConnected
      ) {
        this.clearKeepaliveTimer();
        return;
      }
      void client.query('SELECT 1').catch(() => {
        if (!this.shuttingDown && epoch === this.listenerEpoch && this.listenClient === client) {
          this.handleListenerDisconnect(client);
        }
      });
    }, this.keepaliveIntervalMs);
    this.keepaliveTimer.unref?.();
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect() {
    if (this.shuttingDown || this.reconnectTimer) return;
    const delayMs = Math.min(
      this.reconnectMaxMs,
      Math.round(this.reconnectBaseMs * Math.pow(2, Math.min(this.reconnectAttempts, 6)))
    );
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.shuttingDown) {
        void this.startListener();
      }
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private markEventSeen(eventId: string, nowMs = Date.now()): boolean {
    if (this.seenEvents.size >= MAX_SEEN_EVENTS) {
      for (const [id, exp] of this.seenEvents.entries()) {
        if (exp <= nowMs || this.seenEvents.size >= MAX_SEEN_EVENTS) {
          this.seenEvents.delete(id);
          if (this.seenEvents.size < MAX_SEEN_EVENTS * 0.75) break;
        }
      }
    }

    const existingExp = this.seenEvents.get(eventId);
    if (existingExp !== undefined && existingExp > nowMs) {
      return false; // Duplicate event
    }
    this.seenEvents.set(eventId, nowMs + SEEN_EVENT_TTL_MS);
    return true;
  }

  /**
   * Handles a PostgreSQL NOTIFY payload. Exposed internally for deterministic
   * duplicate/malformed signal testing as well as live PG notifications.
   */
  async handleIncomingSignalPayload(rawPayload: string): Promise<boolean> {
    if (this.shuttingDown) return false;

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawPayload);
    } catch {
      return false;
    }

    if (!parsed || typeof parsed !== 'object') return false;
    const signal = parsed as Partial<DailyGoalSignalPayload>;
    if (
      signal.v !== 1 ||
      typeof signal.eventId !== 'string' ||
      !signal.eventId ||
      typeof signal.originInstanceId !== 'string' ||
      typeof signal.recipientTag !== 'string' ||
      !/^[a-f0-9]{32}$/.test(signal.recipientTag)
    ) {
      return false;
    }

    // Ignore echoes of events already delivered locally by this exact instance
    if (signal.originInstanceId === this.instanceId) {
      return false;
    }

    // Deduplicate repeated deliveries of the same eventId
    if (!this.markEventSeen(signal.eventId)) {
      return false;
    }

    const matchingUids = this.uidsByTag.get(signal.recipientTag);
    if (!matchingUids || matchingUids.size === 0) {
      return false;
    }

    let deliveredAny = false;
    for (const uid of Array.from(matchingUids)) {
      const delivered = await this.reconcileUserFromDb(uid, signal.eventId);
      if (delivered) deliveredAny = true;
    }
    return deliveredAny;
  }

  /**
   * Coalesces concurrent DB fetches for the same user so rapid concurrent writes
   * always finish by pushing the newest authoritative PostgreSQL snapshot.
   */
  async reconcileUserFromDb(uid: string, eventId?: string): Promise<boolean> {
    if (this.shuttingDown) return false;
    if (!this.streamsByUid.has(uid)) return false;

    if (this.reconcilingUids.has(uid)) {
      this.pendingReconcileUids.add(uid);
      return true;
    }

    this.reconcilingUids.add(uid);
    let delivered = false;
    let pass = 0;
    try {
      do {
        this.pendingReconcileUids.delete(uid);
        if (this.shuttingDown || !this.streamsByUid.has(uid)) break;

        const snapshot = await this.fetchSnapshot(uid);
        if (this.shuttingDown) break;
        const effectiveEventId = pass === 0 ? eventId : crypto.randomUUID();
        pass += 1;
        const countWritten = this.deliverToLocalStreams(uid, snapshot, effectiveEventId);
        if (countWritten > 0) delivered = true;
      } while (this.pendingReconcileUids.has(uid) && !this.shuttingDown);
    } catch (err) {
      logger.warn('study_goal_sse_reconcile_failed', {
        instanceId: this.instanceId,
        error: err,
      });
    } finally {
      this.reconcilingUids.delete(uid);
      this.pendingReconcileUids.delete(uid);
    }

    return delivered;
  }

  async reconcileAllLocalUsers(): Promise<number> {
    let countReconciled = 0;
    for (const uid of Array.from(this.streamsByUid.keys())) {
      const ok = await this.reconcileUserFromDb(uid);
      if (ok) countReconciled += 1;
    }
    return countReconciled;
  }

  deliverToLocalStreams(
    uid: string,
    snapshot: DailyStudyGoalSnapshot,
    eventId?: string
  ): number {
    const listeners = this.streamsByUid.get(uid);
    if (!listeners || listeners.size === 0) {
      return 0;
    }

    const idHeader = eventId ? `id: ${eventId}\n` : '';
    const payload = `${idHeader}event: daily-goal\ndata: ${JSON.stringify(snapshot)}\n\n`;
    let written = 0;

    for (const res of Array.from(listeners)) {
      if (res.writableEnded || res.destroyed) {
        listeners.delete(res);
        continue;
      }
      try {
        res.write(payload);
        written += 1;
      } catch {
        listeners.delete(res);
      }
    }

    if (listeners.size === 0) {
      this.streamsByUid.delete(uid);
      const tag = computeOpaqueRecipientTag(uid);
      const tagSet = this.uidsByTag.get(tag);
      if (tagSet) {
        tagSet.delete(uid);
        if (tagSet.size === 0) {
          this.uidsByTag.delete(tag);
        }
      }
    }

    return written;
  }

  /**
   * Broadcasts an authoritative study-goal snapshot to local SSE streams AND
   * emits an opaque PostgreSQL NOTIFY signal so other replicas fetch and push
   * the authoritative PostgreSQL state to their connected streams for `uid`.
   */
  async broadcastUpdate(
    uid: string,
    snapshotOverride?: DailyStudyGoalSnapshot
  ): Promise<DailyStudyGoalSnapshot> {
    const snapshot = snapshotOverride ?? (await this.fetchSnapshot(uid));
    const eventId = crypto.randomUUID();
    this.markEventSeen(eventId);

    this.deliverToLocalStreams(uid, snapshot, eventId);

    if (!this.shuttingDown) {
      const signalPayload: DailyGoalSignalPayload = {
        v: 1,
        eventId,
        originInstanceId: this.instanceId,
        recipientTag: computeOpaqueRecipientTag(uid),
      };
      try {
        await this.publishNotify(this.channel, JSON.stringify(signalPayload));
      } catch (err) {
        // Cross-replica signal failure must never fail an already-committed study-goal write;
        // remote clients recover automatically on listener reconnect or periodic fetch.
        logger.warn('study_goal_sse_pg_notify_failed', {
          instanceId: this.instanceId,
          error: err,
        });
      }
    }

    return snapshot;
  }

  async stopListener(): Promise<void> {
    this.listenerEpoch += 1;
    this.clearKeepaliveTimer();
    this.clearReconnectTimer();

    const client = this.listenClient;
    const onNotif = this.activeOnNotification;
    const onErr = this.activeOnError;
    const onEnd = this.activeOnEnd;

    this.listenClient = null;
    this.activeOnNotification = null;
    this.activeOnError = null;
    this.activeOnEnd = null;
    this.listenerConnected = false;

    if (client) {
      try {
        await client.query(`UNLISTEN "${this.channel}"`).catch(() => {});
      } finally {
        this.detachAndCloseClient(client, onNotif, onErr, onEnd);
      }
    }
  }

  closeAllStreams(): number {
    let closed = 0;
    for (const listeners of this.streamsByUid.values()) {
      for (const res of Array.from(listeners)) {
        closed += 1;
        try {
          if (!res.writableEnded && !res.destroyed) {
            res.end();
          }
        } catch {
          // Ignore already-closed SSE streams during shutdown
        }
      }
      listeners.clear();
    }
    this.streamsByUid.clear();
    this.uidsByTag.clear();
    void this.stopListener();
    return closed;
  }

  async shutdown(): Promise<{ closedStreams: number }> {
    this.shuttingDown = true;
    this.clearReconnectTimer();

    const closedStreams = this.closeAllStreams();
    this.seenEvents.clear();
    this.reconcilingUids.clear();
    this.pendingReconcileUids.clear();

    await this.stopListener();

    return { closedStreams };
  }
}

export function createStudyGoalSseHub(options?: StudyGoalSseHubOptions): StudyGoalSseHub {
  return new StudyGoalSseHub(options);
}
