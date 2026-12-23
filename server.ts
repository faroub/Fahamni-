import 'dotenv/config';
import express from 'express';
import type { Server } from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  reconcileOrphanedDocumentFiles,
  verifyDocumentStorageWritable,
} from './src/db/documents.ts';
import {
  closeDatabasePool,
  isCrossReplicaPgListenSupported,
} from './src/db/index.ts';
import { expireStalePendingPayments } from './src/db/subscriptions.ts';
import {
  type AppRuntimeConfig,
  StartupConfigError,
  validateStartupEnvironment,
} from './src/lib/envConfig.ts';
import type { IdTokenVerifier } from './src/lib/firebase-admin.ts';
import {
  apiAccessLogMiddleware,
  correlationIdMiddleware,
  getCorrelationId,
  logger,
  setMinLogLevel,
} from './src/lib/logger.ts';
import {
  createRequireAuthMiddleware,
  optionalAuth as defaultOptionalAuth,
  requireAuth as defaultRequireAuth,
} from './src/middleware/auth.ts';
import {
  createCorsOriginMiddleware,
  createGlobalErrorHandler,
  createInFlightRequestTracker,
  createSecurityHeadersMiddleware,
  type InFlightRequestTracker,
  registerHealthAndReadinessRoutes,
  registerUnmatchedApiAndProductionStaticRoutes,
} from './src/middleware/httpSecurity.ts';
import {
  registerAccountAndBootstrapRoutes,
  registerAdminAndDocumentRoutes,
} from './src/routes/accountAndAdminRoutes.ts';
import { type GeminiModelsClient, getAiClient } from './src/routes/aiRouteHelpers.ts';
import {
  registerLearningSubscriptionAndNotificationRoutes,
  registerStudentDashboardAndExamRoutes,
} from './src/routes/studentWorkspaceRoutes.ts';
import { registerTutorAndPracticeRoutes } from './src/routes/tutorAndPracticeRoutes.ts';
import {
  awaitPendingAiQuotaFinalizations,
  reclaimAllExpiredAiReservations,
} from './src/services/aiQuotaService.ts';
import {
  cleanupExpiredRateLimitBuckets,
  DEFAULT_API_JSON_BODY_LIMIT,
  extractClientIp,
  recordAiSecurityEvent,
} from './src/services/aiSecurityService.ts';
import { runAutomatedPeakReminderSweep } from './src/services/peakStudyReminderService.ts';
import {
  abortAllActiveSchedulerJobs,
  getActiveSchedulerJobCount,
  runWithDistributedSchedulerLock,
  SCHEDULER_INSTANCE_ID,
  waitForActiveSchedulerJobs,
} from './src/services/schedulerService.ts';
import {
  getActiveDailyGoalStreamCount,
  shutdownStudyGoalSseHub,
  startStudyGoalCrossReplicaListener,
} from './src/services/studyGoalService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type { GeminiModelsClient } from './src/routes/aiRouteHelpers.ts';

export interface CreateAppOptions {
  runtimeConfig?: AppRuntimeConfig;
  verifyIdToken?: IdTokenVerifier;
  aiClient?: GeminiModelsClient;
  isShuttingDown?: () => boolean;
  mountFrontend?: boolean;
}

export async function createApp(options: CreateAppOptions = {}): Promise<{
  app: express.Express;
  runtimeConfig: AppRuntimeConfig;
  inFlightTracker: InFlightRequestTracker;
}> {
  const runtimeConfig =
    options.runtimeConfig ??
    validateStartupEnvironment({
      requireDistIndex: options.mountFrontend !== false && process.env.NODE_ENV === 'production',
    });
  setMinLogLevel(runtimeConfig.logLevel);

  const requireAuth = options.verifyIdToken
    ? createRequireAuthMiddleware({ verifyIdToken: options.verifyIdToken })
    : defaultRequireAuth;
  const optionalAuth = options.verifyIdToken
    ? createRequireAuthMiddleware({ verifyIdToken: options.verifyIdToken, optional: true })
    : defaultOptionalAuth;
  const resolveAiClient = (): GeminiModelsClient => options.aiClient ?? getAiClient();
  const inFlightTracker = createInFlightRequestTracker({
    isDraining: () => options.isShuttingDown?.() ?? false,
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', runtimeConfig.trustProxyHops);

  app.use(correlationIdMiddleware);
  app.use(apiAccessLogMiddleware);
  app.use(createSecurityHeadersMiddleware(runtimeConfig));
  app.use(createCorsOriginMiddleware(runtimeConfig));
  app.use(inFlightTracker.middleware);

  const captureRawBody = (req: express.Request, _res: express.Response, buf: Buffer) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
  };

  // Route-scoped JSON body size limits:
  // 1) Admin official PDF archive upload: up to 17 MB (12 MB decoded PDF + Base64 overhead)
  app.use(
    '/api/admin/exams/:examId/upload-pdf',
    express.json({ limit: '17mb', verify: captureRawBody })
  );
  // 2) Multimodal AI Tutor solve (image up to 5 MB or PDF up to 8 MB + Base64 overhead)
  app.use('/api/tutor/solve', express.json({ limit: '14mb', verify: captureRawBody }));
  // 3) Multimodal AI Exam Grader (handwritten solution image up to 5 MB + Base64 overhead)
  app.use('/api/exam/grade', express.json({ limit: '9mb', verify: captureRawBody }));
  // 4) Strict default JSON body limit across all other API routes (256 KB)
  app.use(
    express.json({
      limit: DEFAULT_API_JSON_BODY_LIMIT,
      verify: captureRawBody,
    })
  );

  // Safe JSON body-parser error handler (no stack traces or internal body-parser leaks)
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!err) return next();
      const correlationId = getCorrelationId();
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : typeof (err as { statusCode?: unknown })?.statusCode === 'number'
            ? (err as { statusCode: number }).statusCode
            : 500;
      const errType = (err as { type?: unknown })?.type;

      if (errType === 'entity.too.large' || status === 413) {
        void recordAiSecurityEvent({
          actorUid: null,
          action: 'AI_PAYLOAD_TOO_LARGE',
          endpoint: req.path,
          ip: extractClientIp(req),
          reason: 'HTTP JSON request exceeded global body size limit',
        });
        return res.status(413).json({
          error: 'Request payload is too large.',
          code: 'AI_PAYLOAD_TOO_LARGE',
          ...(correlationId ? { correlationId } : {}),
        });
      }
      if (errType === 'entity.parse.failed' || status === 400) {
        return res.status(400).json({
          error: 'Malformed JSON request body.',
          code: 'INVALID_JSON',
          ...(correlationId ? { correlationId } : {}),
        });
      }
      logger.error('unhandled_request_middleware_error', {
        path: req.path,
        method: req.method,
        error: err,
      });
      return res.status(500).json({
        error: 'Internal server error.',
        code: 'INTERNAL_SERVER_ERROR',
        ...(correlationId ? { correlationId } : {}),
      });
    }
  );

  registerHealthAndReadinessRoutes(app, {
    config: runtimeConfig,
    isShuttingDown: () => options.isShuttingDown?.() ?? false,
  });

  // Modular API route registration
  registerAccountAndBootstrapRoutes(app, { requireAuth });
  registerStudentDashboardAndExamRoutes(app, {
    requireAuth,
    aiClientOption: options.aiClient,
  });
  registerAdminAndDocumentRoutes(app, {
    requireAuth,
    optionalAuth,
  });
  registerTutorAndPracticeRoutes(app, {
    requireAuth,
    resolveAiClient,
  });
  registerLearningSubscriptionAndNotificationRoutes(app, {
    requireAuth,
  });

  if (options.mountFrontend === false) {
    app.all('/api', (_req, res) => {
      const correlationId = getCorrelationId();
      return res.status(404).json({
        error: 'API endpoint not found.',
        code: 'API_ROUTE_NOT_FOUND',
        ...(correlationId ? { correlationId } : {}),
      });
    });
    app.all(/^\/api\//, (_req, res) => {
      const correlationId = getCorrelationId();
      return res.status(404).json({
        error: 'API endpoint not found.',
        code: 'API_ROUTE_NOT_FOUND',
        ...(correlationId ? { correlationId } : {}),
      });
    });
  } else if (!runtimeConfig.isProduction && process.env.SERVE_STATIC_DIST !== 'true') {
    // Ensure unmatched /api/* endpoints return structured JSON 404 even in dev mode
    app.all('/api', (_req, res) => {
      const correlationId = getCorrelationId();
      return res.status(404).json({
        error: 'API endpoint not found.',
        code: 'API_ROUTE_NOT_FOUND',
        ...(correlationId ? { correlationId } : {}),
      });
    });
    app.all(/^\/api\//, (_req, res) => {
      const correlationId = getCorrelationId();
      return res.status(404).json({
        error: 'API endpoint not found.',
        code: 'API_ROUTE_NOT_FOUND',
        ...(correlationId ? { correlationId } : {}),
      });
    });

    const disableHmr = process.env.DISABLE_HMR === 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(disableHmr ? { hmr: false, ws: false } : {}),
      },
      ...(disableHmr
        ? {
            plugins: [
              {
                name: 'fahamni-disable-vite-client-ws',
                apply: 'serve',
                transform(code: string, id: string) {
                  if (id.includes('vite/dist/client/client.mjs')) {
                    return code.replace(
                      'transport.connect(createHMRHandler(handleMessage));',
                      '/* Vite HMR WebSocket disabled via DISABLE_HMR=true */'
                    );
                  }
                  return null;
                },
              },
            ],
          }
        : {}),
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // `FRONTEND_DIST_DIR` lets the browser E2E harness serve a dedicated
    // bundle (e.g. `dist-e2e`) without overwriting the audited production `dist/`.
    const distPath = path.resolve(__dirname, process.env.FRONTEND_DIST_DIR || 'dist');
    registerUnmatchedApiAndProductionStaticRoutes(app, distPath);
  }

  app.use(createGlobalErrorHandler());

  return { app, runtimeConfig, inFlightTracker };
}

async function startServer() {
  let isShuttingDown = false;
  const { app, runtimeConfig, inFlightTracker } = await createApp({
    isShuttingDown: () => isShuttingDown,
  });

  await verifyDocumentStorageWritable();

  logger.info('startup_config_validated', {
    nodeEnv: runtimeConfig.nodeEnv,
    port: runtimeConfig.port,
    schedulerEnabled: runtimeConfig.schedulerEnabled,
    sqlPoolMax: runtimeConfig.sqlPoolMax,
    sqlSslMode: runtimeConfig.sqlSslMode,
    sqlConfigured: runtimeConfig.sqlConfigured,
    geminiConfigured: runtimeConfig.geminiConfigured,
    documentStorageMode: runtimeConfig.documentStorageMode,
    deploymentReplicas: runtimeConfig.deploymentReplicas,
    paymentProviderMode: runtimeConfig.paymentProviderMode,
    instanceId: SCHEDULER_INSTANCE_ID,
  });

  const scheduledTimers: NodeJS.Timeout[] = [];
  const shutdownController = new AbortController();

  /**
   * Distributed Scheduled Job Registry (Cancellation & Idempotency Strategies):
   * 1. `ai_quota_reclamation`:
   *    - Cancellation: checks `ctx.signal` and `ctx.verifyOwnershipOrThrow()` before each user bucket transaction.
   *    - Idempotency: per-bucket `FOR UPDATE` row lock + `status = 'RESERVED' AND expires_at <= now` predicate + exact SQL sum reconciliation.
   * 2. `rate_limit_cleanup`:
   *    - Cancellation: checks `ctx.signal` and `ctx.verifyOwnershipOrThrow()` immediately before DELETE.
   *    - Idempotency: deletes strictly expired rows (`expires_at <= now`); re-running is a safe no-op.
   * 3. `stale_pending_payment_expiration`:
   *    - Cancellation: checks `ctx.signal` and `ctx.verifyOwnershipOrThrow()` before each payment transaction.
   *    - Idempotency: global lock order (`student_profiles` -> `payments` -> `subscriptions`) + `WHERE status = 'PENDING' AND created_at <= cutoff`; never mutates `COMPLETED`/`ACTIVE` records.
   * 4. `peak_study_reminder_sweep`:
   *    - Cancellation: checks `ctx.signal` and `ctx.verifyOwnershipOrThrow()` before evaluating and before inserting each student notification; never swallows scheduler abort/lease errors.
   *    - Idempotency: per-student PostgreSQL `pg_advisory_xact_lock` + same-day deduplication check guarantees <= 1 reminder/day even across concurrent triggers.
   * 5. `document_orphan_reconciliation`:
   *    - Cancellation: checks `ctx.signal` (and `ctx.verifyOwnershipOrThrow()` when coordinated under distributed lease) before each directory entry.
   *    - Idempotency: respects grace period + active in-flight upload tracking; unlinking already-removed files ignores `ENOENT`.
   */
  const runDistributedMaintenanceJobs = async () => {
    if (isShuttingDown || !runtimeConfig.schedulerEnabled) return;

    await runWithDistributedSchedulerLock(
      {
        jobName: 'ai_quota_reclamation',
        leaseTtlMs: 90_000,
        cooldownMs: 110_000,
        signal: shutdownController.signal,
      },
      (ctx) =>
        reclaimAllExpiredAiReservations(new Date(), {
          signal: ctx.signal,
          beforeBucketStep: () => ctx.verifyOwnershipOrThrow(),
        })
    ).catch((err) => {
      logger.error('scheduler_ai_quota_reclamation_failed', { error: err });
    });

    if (isShuttingDown) return;

    await runWithDistributedSchedulerLock(
      {
        jobName: 'rate_limit_cleanup',
        leaseTtlMs: 90_000,
        cooldownMs: 110_000,
        signal: shutdownController.signal,
      },
      (ctx) =>
        cleanupExpiredRateLimitBuckets(new Date(), {
          signal: ctx.signal,
          beforeDelete: () => ctx.verifyOwnershipOrThrow(),
        })
    ).catch((err) => {
      logger.error('scheduler_rate_limit_cleanup_failed', { error: err });
    });

    if (isShuttingDown) return;

    await runWithDistributedSchedulerLock(
      {
        jobName: 'stale_pending_payment_expiration',
        leaseTtlMs: 90_000,
        cooldownMs: 5 * 60_000,
        signal: shutdownController.signal,
      },
      (ctx) =>
        expireStalePendingPayments({
          signal: ctx.signal,
          beforeEachPayment: () => ctx.verifyOwnershipOrThrow(),
        })
    ).catch((err) => {
      logger.error('scheduler_stale_pending_payment_expiration_failed', { error: err });
    });
  };

  const runDistributedPeakReminderJob = async () => {
    if (isShuttingDown || !runtimeConfig.schedulerEnabled) return;

    await runWithDistributedSchedulerLock(
      {
        jobName: 'peak_study_reminder_sweep',
        leaseTtlMs: 5 * 60_000,
        cooldownMs: 9 * 60_000,
        signal: shutdownController.signal,
      },
      (ctx) =>
        runAutomatedPeakReminderSweep({
          signal: ctx.signal,
          beforeEachStudent: () => ctx.verifyOwnershipOrThrow(),
        })
    ).catch((err) => {
      logger.error('scheduler_peak_reminder_sweep_failed', { error: err });
    });
  };

  const runDocumentReconciliationJob = async () => {
    if (isShuttingDown || !runtimeConfig.schedulerEnabled) return;

    await runWithDistributedSchedulerLock(
      {
        jobName: 'document_orphan_reconciliation',
        leaseTtlMs: 2 * 60_000,
        cooldownMs: 9 * 60_000,
        signal: shutdownController.signal,
      },
      (ctx) =>
        reconcileOrphanedDocumentFiles({
          signal: ctx.signal,
          beforeEntryStep: () => ctx.verifyOwnershipOrThrow(),
        })
    ).catch((err) => {
      logger.error('document_storage_reconciliation_failed', { error: err });
    });
  };

  const httpServer: Server = app.listen(runtimeConfig.port, '0.0.0.0', () => {
    logger.info('fahamni_server_listening', {
      port: runtimeConfig.port,
      nodeEnv: runtimeConfig.nodeEnv,
      instanceId: SCHEDULER_INSTANCE_ID,
    });

    if (
      runtimeConfig.sqlConfigured &&
      isCrossReplicaPgListenSupported() &&
      (runtimeConfig.isProduction || runtimeConfig.deploymentReplicas > 1)
    ) {
      void startStudyGoalCrossReplicaListener();
    }

    if (runtimeConfig.schedulerEnabled && runtimeConfig.sqlConfigured) {
      void runDistributedMaintenanceJobs();
      void runDocumentReconciliationJob();

      const quotaReclaimTimer = setInterval(() => {
        void runDistributedMaintenanceJobs();
      }, 2 * 60 * 1000);
      quotaReclaimTimer.unref();
      scheduledTimers.push(quotaReclaimTimer);

      const initialSweepTimer = setTimeout(() => {
        void runDistributedPeakReminderJob();
      }, 15_000);
      initialSweepTimer.unref();
      scheduledTimers.push(initialSweepTimer);

      const recurringSweepTimer = setInterval(() => {
        void runDistributedPeakReminderJob();
        void runDocumentReconciliationJob();
      }, 10 * 60 * 1000);
      recurringSweepTimer.unref();
      scheduledTimers.push(recurringSweepTimer);
    }
  });

  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      logger.error('server_port_already_in_use', {
        port: runtimeConfig.port,
        error: err.message,
      });
    } else {
      logger.error('server_listen_error', {
        port: runtimeConfig.port,
        error: err.message,
      });
    }
    process.exit(1);
  });

  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  let shutdownPromise: Promise<void> | null = null;
  const gracefulShutdown = (signal: string) => {
    if (shutdownPromise) return shutdownPromise;
    isShuttingDown = true;

    shutdownPromise = (async () => {
      logger.info('graceful_shutdown_started', {
        signal,
        activeSseStreams: getActiveDailyGoalStreamCount(),
        inFlightHttpRequests: inFlightTracker.getActiveCount(),
        activeSchedulerJobs: getActiveSchedulerJobCount(),
      });

      for (const timer of scheduledTimers) {
        clearInterval(timer);
        clearTimeout(timer);
      }

      if (!shutdownController.signal.aborted) {
        shutdownController.abort(`signal:${signal}`);
      }
      const abortedSchedulerJobs = abortAllActiveSchedulerJobs(`signal:${signal}`);

      const { closedStreams: closedSseStreams } = await shutdownStudyGoalSseHub();

      // Stop accepting new connections and wait for active in-flight HTTP/AI requests to drain
      const httpClosePromise = new Promise<void>((resolve) => {
        const forceTimer = setTimeout(() => {
          logger.warn('http_server_drain_timeout_forcing_close', { signal });
          httpServer.closeAllConnections?.();
          resolve();
        }, 10_000);
        forceTimer.unref();

        httpServer.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
        httpServer.closeIdleConnections?.();
      });

      const [requestsDrained, schedulerDrained] = await Promise.all([
        inFlightTracker.waitForDrain(8_500),
        waitForActiveSchedulerJobs(5_000),
      ]);

      await httpClosePromise;
      await awaitPendingAiQuotaFinalizations().catch(() => undefined);
      await closeDatabasePool(5_000);

      logger.info('graceful_shutdown_completed', {
        signal,
        closedSseStreams,
        abortedSchedulerJobs,
        requestsDrained,
        schedulerDrained,
      });
      process.exit(0);
    })();

    return shutdownPromise;
  };

  process.once('SIGTERM', () => {
    void gracefulShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void gracefulShutdown('SIGINT');
  });
}

const isDirectServerExecution =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectServerExecution) {
  process.on('unhandledRejection', (reason) => {
    logger.error('process_unhandled_rejection', { error: reason });
  });

  process.on('uncaughtException', (err) => {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED') {
      return;
    }
    logger.error('process_uncaught_exception', { error: err });
    process.exit(1);
  });

  startServer().catch((err) => {
    if (err instanceof StartupConfigError) {
      logger.error('startup_configuration_invalid', {
        missingOrInvalid: err.missingOrInvalid,
        error: err.message,
      });
    } else {
      logger.error('server_startup_failed', { error: err });
    }
    process.exit(1);
  });
}
