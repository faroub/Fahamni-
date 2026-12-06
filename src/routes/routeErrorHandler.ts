import type { Request, Response } from 'express';
import { isDatabaseTransientOrExhaustionError } from '../db/index.ts';
import { getCorrelationId, logger } from '../lib/logger.ts';

export interface RouteErrorOptions {
  fallbackMessage?: string;
  fallbackCode?: string;
  action?: string;
}

/**
 * Centralized API route error handler for FAHAMNI endpoints.
 *
 * Behavior:
 * 1. Maps known safe domain error classes (with status 400..499, 499, or 504)
 *    to safe public messages and error codes.
 * 2. Maps database transient/exhaustion errors to 503 DATABASE_UNAVAILABLE with Retry-After header.
 * 3. Sanitizes all unexpected 500-level errors (database, filesystem, SDK, serialization, TypeErrors)
 *    so raw SQL, file paths, credentials, stack traces, or exception strings are NEVER exposed to HTTP clients.
 * 4. Records full unexpected errors internally with correlation ID, method, path, and user ID.
 * 5. Preserves X-Correlation-Id / correlationId in all error responses.
 */
export function handleApiRouteError(
  res: Response,
  req: Request,
  error: unknown,
  options?: RouteErrorOptions | string
): Response {
  const opts: RouteErrorOptions =
    typeof options === 'string' ? { fallbackMessage: options } : options || {};

  const correlationId = getCorrelationId();
  const actorUid =
    (req as { account?: { uid?: string } }).account?.uid ||
    (req as { user?: { uid?: string } }).user?.uid ||
    null;

  // 1. Check for database transient/exhaustion errors -> return safe 503
  if (isDatabaseTransientOrExhaustionError(error)) {
    logger.error('database_unavailable_or_exhausted', {
      action: opts.action || 'route_error',
      method: req.method,
      path: req.path,
      actorUid,
      error,
    });
    res.setHeader('Retry-After', '5');
    return res.status(503).json({
      error: 'Database service is temporarily busy. Please try again shortly.',
      code: 'DATABASE_UNAVAILABLE',
      ...(correlationId ? { correlationId } : {}),
    });
  }

  // 2. Check for known safe domain errors with status 400..499, 499, or 504
  const errObj =
    typeof error === 'object' && error !== null
      ? (error as { statusCode?: unknown; status?: unknown; code?: unknown; message?: unknown })
      : null;

  const statusNum =
    typeof errObj?.statusCode === 'number'
      ? errObj.statusCode
      : typeof errObj?.status === 'number'
        ? errObj.status
        : null;

  if (statusNum && ((statusNum >= 400 && statusNum < 500) || statusNum === 499 || statusNum === 504)) {
    const code = typeof errObj?.code === 'string' ? errObj.code : undefined;
    const message =
      typeof errObj?.message === 'string' && errObj.message
        ? errObj.message
        : 'Request failed.';
    return res.status(statusNum).json({
      error: message,
      ...(code ? { code } : {}),
      ...(correlationId ? { correlationId } : {}),
    });
  }

  // 3. Unexpected 500-level error: log internally with correlation context & return sanitized payload
  logger.error('unexpected_route_error', {
    action: opts.action || 'route_error',
    method: req.method,
    path: req.path,
    actorUid,
    error,
  });

  const publicMessage =
    opts.fallbackMessage || 'An internal error occurred. Please try again later.';
  const publicCode = opts.fallbackCode || 'INTERNAL_SERVER_ERROR';

  return res.status(500).json({
    error: publicMessage,
    code: publicCode,
    ...(correlationId ? { correlationId } : {}),
  });
}
