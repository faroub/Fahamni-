import { AsyncLocalStorage } from 'async_hooks';
import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RequestLogContext {
  correlationId: string;
  method: string;
  path: string;
  ip?: string;
}

const requestContextStorage = new AsyncLocalStorage<RequestLogContext>();

const SAFE_CORRELATION_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;
const SENSITIVE_KEY_RE =
  /^(authorization|proxy-authorization|cookie|set-cookie|password|sql_password|sql_admin_password|token|idtoken|accesstoken|refreshtoken|secret|apikey|api_key|x-api-key|x-auth-token|gemini_api_key|chargily_api_key|chargily_webhook_secret|payment_webhook_secret|admin_bootstrap_token|database_url|database_url_unpooled|neon_database_url|neon_database_url_unpooled|postgres_url|postgres_url_non_pooling|connectionstring|firebase_service_account|x-admin-confirm|x-chargily-signature|filebase64|attachmentbase64|dataurl|rawbody|requestbody|reqbody|prompt|prompttext|tutorprompt|userprompt|pdfbuffer|pdfbytes|privatekey|credentials)$/i;

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

let activeMinLogLevel: LogLevel = 'info';
let stdoutPipeBroken = false;
let stderrPipeBroken = false;

function isBrokenPipeError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED';
}

if (typeof process !== 'undefined' && process && typeof process.stdout?.on === 'function') {
  process.stdout.on('error', (err: unknown) => {
    if (isBrokenPipeError(err)) {
      stdoutPipeBroken = true;
    }
  });
}
if (typeof process !== 'undefined' && process && typeof process.stderr?.on === 'function') {
  process.stderr.on('error', (err: unknown) => {
    if (isBrokenPipeError(err)) {
      stderrPipeBroken = true;
    }
  });
}

export function setMinLogLevel(level: LogLevel): void {
  activeMinLogLevel = level;
}

export function getCorrelationId(): string | null {
  return requestContextStorage.getStore()?.correlationId ?? null;
}

export function runWithRequestContext<T>(ctx: RequestLogContext, fn: () => T): T {
  return requestContextStorage.run(ctx, fn);
}

export function resolveOrGenerateCorrelationId(req: Request): string {
  const candidates = [req.headers['x-correlation-id'], req.headers['x-request-id']];
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (SAFE_CORRELATION_ID_RE.test(trimmed)) {
        return trimmed;
      }
    }
  }
  return `req_${crypto.randomUUID()}`;
}

export function redactSensitiveText(input: string, maxLength = 600): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/Basic\s+[A-Za-z0-9+/=]{6,}/gi, 'Basic [REDACTED]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/\bsk-[A-Za-z0-9\-_]{16,}/g, '[REDACTED_SECRET_KEY]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_TOKEN]')
    .replace(/postgres(?:ql)?:\/\/[^\s"'`<>)]+/gi, 'postgresql://[REDACTED]')
    .replace(/(?:mysql|mongodb(?:\+srv)?|rediss?):\/\/[^\s"'`<>)]+/gi, '[REDACTED_DB_URL]')
    .replace(/(authorization)\s*:\s*([^\r\n,;]+)/gi, '$1: [REDACTED]')
    .replace(
      /(password|secret|token|apikey|api_key|database_url(?:_unpooled)?|neon_database_url(?:_unpooled)?|postgres_url(?:_non_pooling)?|connection_?string)\s*[=:]\s*([^\s,;]+)/gi,
      '$1=[REDACTED]'
    )
    .replace(/data:[^;,\s]+;base64,[A-Za-z0-9+/=]{24,}/gi, '[REDACTED_DATA_URL]')
    .slice(0, maxLength);
}

export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length > 500 && /^[A-Za-z0-9+/=]+$/.test(value.slice(0, 128))) {
      return `[REDACTED_BASE64:${value.length}chars]`;
    }
    return redactSensitiveText(value);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    const code =
      'code' in value && typeof (value as { code?: unknown }).code === 'string'
        ? (value as { code: string }).code
        : undefined;
    const stack =
      typeof value.stack === 'string' && value.stack.trim()
        ? redactSensitiveText(value.stack, 1200)
        : undefined;
    const cause =
      'cause' in value && (value as { cause?: unknown }).cause !== undefined
        ? redactSensitiveValue((value as { cause?: unknown }).cause, depth + 1)
        : undefined;
    return {
      name: value.name,
      ...(code ? { code } : {}),
      message: redactSensitiveText(value.message),
      ...(stack ? { stack } : {}),
      ...(cause !== undefined ? { cause } : {}),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactSensitiveValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveValue(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function writeStructuredLog(
  level: LogLevel,
  event: string,
  meta?: Record<string, unknown>
): void {
  if (LEVEL_RANK[level] < LEVEL_RANK[activeMinLogLevel]) {
    return;
  }

  const ctx = requestContextStorage.getStore();
  const payload: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    service: 'fahamni-api',
    env: process.env.NODE_ENV || 'development',
    event,
    ...(ctx?.correlationId ? { correlationId: ctx.correlationId } : {}),
    ...(meta ? (redactSensitiveValue(meta) as Record<string, unknown>) : {}),
  };

  const line = JSON.stringify(payload);
  try {
    if (level === 'error' || level === 'warn') {
      if (!stderrPipeBroken) {
        console.error(line);
      }
    } else if (!stdoutPipeBroken) {
      console.log(line);
    }
  } catch (err) {
    if (isBrokenPipeError(err)) {
      if (level === 'error' || level === 'warn') stderrPipeBroken = true;
      else stdoutPipeBroken = true;
      return;
    }
    throw err;
  }
}

export const logger = {
  debug: (event: string, meta?: Record<string, unknown>) =>
    writeStructuredLog('debug', event, meta),
  info: (event: string, meta?: Record<string, unknown>) =>
    writeStructuredLog('info', event, meta),
  warn: (event: string, meta?: Record<string, unknown>) =>
    writeStructuredLog('warn', event, meta),
  error: (event: string, meta?: Record<string, unknown>) =>
    writeStructuredLog('error', event, meta),
};

export interface CorrelatedRequest extends Request {
  correlationId?: string;
}

export function correlationIdMiddleware(
  req: CorrelatedRequest,
  res: Response,
  next: NextFunction
): void {
  const correlationId = resolveOrGenerateCorrelationId(req);
  req.correlationId = correlationId;
  res.setHeader('X-Correlation-Id', correlationId);

  const clientIp =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0].trim()
      : '') ||
    req.ip ||
    req.socket?.remoteAddress ||
    'unknown';

  runWithRequestContext(
    {
      correlationId,
      method: req.method,
      path: req.path,
      ip: clientIp,
    },
    () => next()
  );
}

export function apiAccessLogMiddleware(
  req: CorrelatedRequest,
  res: Response,
  next: NextFunction
): void {
  const startNs = process.hrtime.bigint();
  res.on('finish', () => {
    // Skip noisy health probe info logs unless non-2xx
    if (
      (req.path === '/api/health' ||
        req.path === '/api/ready' ||
        req.path === '/healthz' ||
        req.path === '/readyz') &&
      res.statusCode < 400
    ) {
      return;
    }

    const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    const accountUid = (req as { account?: { uid?: string } }).account?.uid;
    const logMeta: Record<string, unknown> = {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      ...(accountUid ? { uid: accountUid } : {}),
    };

    if (res.statusCode >= 500) {
      logger.error('http_request_error', logMeta);
    } else if (res.statusCode >= 400) {
      logger.warn('http_request_rejected', logMeta);
    } else {
      logger.info('http_request_completed', logMeta);
    }
  });
  next();
}
