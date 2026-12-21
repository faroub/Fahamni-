import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import type { AppRuntimeConfig } from '../lib/envConfig.ts';
import { getCorrelationId, logger } from '../lib/logger.ts';
import {
  checkDatabaseReadiness,
  isDatabaseTransientOrExhaustionError,
} from '../db/index.ts';

function normalizeHeaderOrigin(rawOrigin: string): string | null {
  const trimmed = rawOrigin.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    // Reject origins containing embedded credentials (e.g. http://user:pass@evil.com)
    if (parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isOriginAllowed(
  requestOrigin: string,
  req: Request,
  config: AppRuntimeConfig
): boolean {
  const normalized = normalizeHeaderOrigin(requestOrigin);
  if (!normalized) return false;

  if (config.allowedCorsOrigins.includes(normalized)) {
    return true;
  }

  // Allow exact same-origin requests matching active Host + protocol (honoring TRUST_PROXY_HOPS)
  const proto =
    config.trustProxyHops > 0 &&
    typeof req.headers['x-forwarded-proto'] === 'string' &&
    req.headers['x-forwarded-proto'].trim()
      ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
      : req.protocol || 'http';

  const hostHeader = req.get('host');
  if (hostHeader) {
    const sameHostOrigin = normalizeHeaderOrigin(`${proto}://${hostHeader}`);
    if (sameHostOrigin && sameHostOrigin === normalized) {
      return true;
    }
  }

  // In local non-production dev/test mode, allow localhost / 127.0.0.1 loopback origins
  if (!config.isProduction) {
    try {
      const parsed = new URL(normalized);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Applies defensive HTTP security headers compatible with:
 * - AI Studio preview iFrame embedding (`frame-ancestors` policy)
 * - Firebase Auth Google Sign-In popup (`Cross-Origin-Opener-Policy: same-origin-allow-popups`)
 * - Vite / React + KaTeX + Tailwind SPA frontend
 */
export function createSecurityHeadersMiddleware(config: AppRuntimeConfig) {
  const frameAncestorsDirective = config.frameAncestors.join(' ');
  const apiCsp = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${frameAncestorsDirective}`,
  ].join('; ');

  const scriptSrcDirectives = config.isProduction
    ? "script-src 'self' https://apis.google.com https://www.gstatic.com https://*.google.com https://*.firebaseapp.com https://cdn.jsdelivr.net"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://apis.google.com https://www.gstatic.com https://*.google.com https://*.firebaseapp.com https://cdn.jsdelivr.net";

  const documentCsp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    `frame-ancestors ${frameAncestorsDirective}`,
    scriptSrcDirectives,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
    "font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' ws: wss: https://*.googleapis.com https://*.firebaseio.com https://securetoken.googleapis.com https://identitytoolkit.googleapis.com https://*.google.com https://*.gstatic.com https://cdn.jsdelivr.net",
    "worker-src 'self' blob:",
    "frame-src 'self' blob: data: https://*.firebaseapp.com https://accounts.google.com https://*.google.com",
    ...(config.isProduction ? ['upgrade-insecure-requests'] : []),
  ].join('; ');

  return function securityHeadersMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    // Required so Firebase signInWithPopup keeps opener reference across Google OAuth window
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

    if (config.isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    if (req.path.startsWith('/api/')) {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      if (!res.hasHeader('Content-Security-Policy')) {
        res.setHeader('Content-Security-Policy', apiCsp);
      }
    } else if (!res.hasHeader('Content-Security-Policy')) {
      res.setHeader('Content-Security-Policy', documentCsp);
    }

    next();
  };
}

/**
 * Enforces explicit origin allowlist CORS behavior on `/api/*` routes.
 * - Never reflects arbitrary origins or sets wildcard `*`.
 * - Rejects disallowed cross-origin requests on `/api/*` with `403`.
 * - Allows non-browser / server-to-server requests that omit `Origin` header.
 */
export function createCorsOriginMiddleware(config: AppRuntimeConfig) {
  return function corsOriginMiddleware(req: Request, res: Response, next: NextFunction): void {
    const originHeader = req.headers.origin;
    res.vary('Origin');

    if (!originHeader || typeof originHeader !== 'string') {
      return next();
    }

    if (!isOriginAllowed(originHeader, req, config)) {
      if (req.path.startsWith('/api/')) {
        const correlationId = getCorrelationId();
        res.status(403).json({
          error: 'Cross-origin request denied by server CORS policy.',
          code: 'CORS_ORIGIN_FORBIDDEN',
          ...(correlationId ? { correlationId } : {}),
        });
        return;
      }
      next();
      return;
    }

    const normalizedOrigin = normalizeHeaderOrigin(originHeader)!;
    res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader(
      'Access-Control-Allow-Methods',
      'GET, POST, PUT, PATCH, DELETE, OPTIONS'
    );
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, X-Correlation-Id, X-Request-Id, X-Admin-Confirm, Idempotency-Key'
    );
    res.setHeader(
      'Access-Control-Expose-Headers',
      'X-Correlation-Id, Content-Disposition, X-Fahamni-Pdf-Source'
    );
    res.setHeader('Access-Control-Max-Age', '600');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    next();
  };
}

/**
 * Determines whether a non-API GET request looks like a static asset/file path
 * (e.g. `.js`, `.css`, `.png`, `.svg`, `.map`, `.json`) rather than a client-side SPA route.
 * Missing static files must return 404 instead of silently serving `index.html`.
 */
export function isFileAssetRequestPath(reqPath: string): boolean {
  if (reqPath.startsWith('/assets/')) return true;
  const baseName = path.posix.basename(reqPath);
  if (!baseName || baseName === '/') return false;
  return /\.[a-z0-9]{1,8}$/i.test(baseName);
}

export function registerHealthAndReadinessRoutes(
  app: Express,
  options: {
    config: AppRuntimeConfig;
    isShuttingDown: () => boolean;
    checkDbReadiness?: typeof checkDatabaseReadiness;
  }
): void {
  const runReadinessPing = options.checkDbReadiness ?? checkDatabaseReadiness;

  const livenessHandler = (_req: Request, res: Response) => {
    const correlationId = getCorrelationId();
    if (options.isShuttingDown()) {
      return res.status(503).json({
        ok: false,
        status: 'draining',
        ...(correlationId ? { correlationId } : {}),
      });
    }
    return res.json({
      ok: true,
      status: 'alive',
      configured: options.config.geminiConfigured,
      uptimeSeconds: Math.round(process.uptime()),
      ...(correlationId ? { correlationId } : {}),
    });
  };

  const readinessHandler = async (_req: Request, res: Response) => {
    const correlationId = getCorrelationId();
    if (options.isShuttingDown()) {
      return res.status(503).json({
        ok: false,
        status: 'draining',
        checks: { database: { ok: false, reason: 'SERVER_SHUTTING_DOWN' } },
        ...(correlationId ? { correlationId } : {}),
      });
    }

    const dbHealth = await runReadinessPing(2500);
    if (!dbHealth.ok) {
      return res.status(503).json({
        ok: false,
        status: 'degraded',
        checks: {
          database: {
            ok: false,
            latencyMs: dbHealth.latencyMs,
            reason: dbHealth.reason || 'DATABASE_UNAVAILABLE',
          },
        },
        ...(correlationId ? { correlationId } : {}),
      });
    }

    return res.json({
      ok: true,
      status: 'ready',
      checks: {
        database: {
          ok: true,
          latencyMs: dbHealth.latencyMs,
        },
      },
      ...(correlationId ? { correlationId } : {}),
    });
  };

  app.get('/api/health', livenessHandler);
  app.get('/healthz', livenessHandler);
  app.get('/api/ready', readinessHandler);
  app.get('/api/health/ready', readinessHandler);
  app.get('/readyz', readinessHandler);
}

export function registerUnmatchedApiAndProductionStaticRoutes(
  app: Express,
  distPath: string
): void {
  // Never serve SPA index.html for unknown /api/* endpoints.
  // Handle both the exact `/api` path and `/api/<anything>` so that no API
  // path ever falls through to the SPA index.html fallback.
  app.all('/api', (_req: Request, res: Response) => {
    const correlationId = getCorrelationId();
    return res.status(404).json({
      error: 'API endpoint not found.',
      code: 'API_ROUTE_NOT_FOUND',
      ...(correlationId ? { correlationId } : {}),
    });
  });
  app.all(/^\/api\//, (_req: Request, res: Response) => {
    const correlationId = getCorrelationId();
    return res.status(404).json({
      error: 'API endpoint not found.',
      code: 'API_ROUTE_NOT_FOUND',
      ...(correlationId ? { correlationId } : {}),
    });
  });

  app.use(
    express.static(distPath, {
      index: false,
      dotfiles: 'ignore',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=3600');
        }
      },
    })
  );

  app.get(/.*/, (req: Request, res: Response) => {
    const correlationId = getCorrelationId();
    if (isFileAssetRequestPath(req.path)) {
      return res.status(404).json({
        error: 'Static asset not found.',
        code: 'ASSET_NOT_FOUND',
        ...(correlationId ? { correlationId } : {}),
      });
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    return res.sendFile(path.join(distPath, 'index.html'));
  });
}

export interface InFlightRequestTracker {
  middleware: (req: Request, res: Response, next: NextFunction) => void;
  getActiveCount: () => number;
  waitForDrain: (timeoutMs?: number) => Promise<boolean>;
}

/**
 * Tracks active in-flight HTTP requests (excluding long-lived SSE streams and health probes)
 * so graceful shutdown can await in-flight database/AI requests before closing the DB pool.
 */
export function createInFlightRequestTracker(options?: {
  isDraining?: () => boolean;
}): InFlightRequestTracker {
  let activeCount = 0;
  const drainWaiters = new Set<() => void>();

  const notifyIfDrained = () => {
    if (activeCount <= 0) {
      activeCount = 0;
      for (const resolve of drainWaiters) {
        resolve();
      }
      drainWaiters.clear();
    }
  };

  const isExcludedPath = (reqPath: string): boolean =>
    reqPath === '/api/health' ||
    reqPath === '/healthz' ||
    reqPath === '/api/ready' ||
    reqPath === '/api/health/ready' ||
    reqPath === '/readyz' ||
    reqPath === '/api/dashboard/daily-goal/stream';

  const middleware = (req: Request, res: Response, next: NextFunction): void => {
    if (isExcludedPath(req.path)) {
      return next();
    }

    if (options?.isDraining?.() && req.path.startsWith('/api/')) {
      const correlationId = getCorrelationId();
      res.setHeader('Retry-After', '5');
      res.setHeader('Connection', 'close');
      res.status(503).json({
        error: 'Server is draining for maintenance. Please retry shortly.',
        code: 'SERVER_DRAINING',
        ...(correlationId ? { correlationId } : {}),
      });
      return;
    }

    activeCount += 1;
    let settled = false;
    const onComplete = () => {
      if (settled) return;
      settled = true;
      res.removeListener('finish', onComplete);
      res.removeListener('close', onComplete);
      activeCount = Math.max(0, activeCount - 1);
      notifyIfDrained();
    };

    res.on('finish', onComplete);
    res.on('close', onComplete);
    next();
  };

  const waitForDrain = async (timeoutMs = 8_000): Promise<boolean> => {
    if (activeCount <= 0) return true;
    return new Promise<boolean>((resolve) => {
      let timer: NodeJS.Timeout | null = null;
      const onDrained = () => {
        if (timer) clearTimeout(timer);
        drainWaiters.delete(onDrained);
        resolve(true);
      };
      drainWaiters.add(onDrained);
      timer = setTimeout(() => {
        drainWaiters.delete(onDrained);
        resolve(activeCount <= 0);
      }, Math.max(50, timeoutMs));
      timer.unref?.();
    });
  };

  return {
    middleware,
    getActiveCount: () => activeCount,
    waitForDrain,
  };
}

export function createGlobalErrorHandler() {
  return function globalErrorHandler(
    err: unknown,
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    if (!err) return next();
    if (res.headersSent) return next(err);

    const correlationId = getCorrelationId();

    if (isDatabaseTransientOrExhaustionError(err)) {
      logger.error('database_unavailable_or_exhausted', {
        method: req.method,
        path: req.path,
        error: err,
      });
      res.setHeader('Retry-After', '5');
      res.status(503).json({
        error: 'Database service is temporarily busy. Please try again shortly.',
        code: 'DATABASE_UNAVAILABLE',
        ...(correlationId ? { correlationId } : {}),
      });
      return;
    }

    logger.error('unhandled_express_error', {
      method: req.method,
      path: req.path,
      error: err,
    });
    res.status(500).json({
      error: 'Internal server error.',
      code: 'INTERNAL_SERVER_ERROR',
      ...(correlationId ? { correlationId } : {}),
    });
  };
}
