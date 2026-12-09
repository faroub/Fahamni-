import { auth } from './firebase';

export type ApiErrorCode =
  | 'AUTH_REQUIRED'
  | 'SESSION_REVOKED'
  | 'ACCOUNT_DEACTIVATED'
  | 'EMAIL_NOT_VERIFIED'
  | 'TOKEN_REFRESH_FAILED'
  | 'NETWORK_TIMEOUT'
  | 'NETWORK_ERROR'
  | 'REQUEST_ABORTED'
  | 'SERVER_UNAVAILABLE'
  | string;

export class ApiError extends Error {
  status: number;
  code: ApiErrorCode;
  payload?: unknown;

  constructor(message: string, status: number, code: ApiErrorCode = 'NETWORK_ERROR', payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export const TERMINAL_AUTH_CODES = new Set<string>([
  'SESSION_REVOKED',
  'ACCOUNT_DEACTIVATED',
  'ACCOUNT_DISABLED',
  'ACCOUNT_DELETED',
  'EMAIL_NOT_VERIFIED',
  'TOKEN_REFRESH_FAILED',
  'IDENTITY_EMAIL_CONFLICT',
]);

export function isTerminalAuthError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { code?: string; status?: number };
  if (err.code && TERMINAL_AUTH_CODES.has(err.code)) {
    return true;
  }
  return false;
}

export type SessionErrorListener = (error: ApiError) => void;

let globalSessionErrorListener: SessionErrorListener | null = null;
let isHandlingTerminalSessionError = false;

export function setGlobalSessionErrorListener(listener: SessionErrorListener | null): void {
  globalSessionErrorListener = listener;
}

export function resetTerminalSessionErrorFlag(): void {
  isHandlingTerminalSessionError = false;
}

export function notifyTerminalSessionError(error: ApiError): void {
  if (isHandlingTerminalSessionError) return;
  isHandlingTerminalSessionError = true;
  try {
    globalSessionErrorListener?.(error);
  } catch {
    // Non-blocking error handler safety
  }
}

export const DEFAULT_API_TIMEOUT_MS = 60_000;
export const SHORT_API_TIMEOUT_MS = 10_000;

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
  isIdempotent?: boolean;
}

function resolveDefaultTimeoutMs(input: string): number {
  const urlPath = typeof input === 'string' ? input.split('?')[0] : '';
  if (
    urlPath === '/api/health' ||
    urlPath === '/api/ready' ||
    urlPath === '/healthz' ||
    urlPath === '/readyz' ||
    urlPath === '/api/admin/bootstrap/status'
  ) {
    return SHORT_API_TIMEOUT_MS;
  }
  return DEFAULT_API_TIMEOUT_MS;
}

export function hasIdempotencyKeyHeader(headers?: HeadersInit): boolean {
  if (!headers) return false;
  if (headers instanceof Headers) {
    return headers.has('Idempotency-Key') || headers.has('idempotency-key');
  }
  if (Array.isArray(headers)) {
    return headers.some(([k]) => k.toLowerCase() === 'idempotency-key');
  }
  if (typeof headers === 'object') {
    return Object.keys(headers).some((k) => k.toLowerCase() === 'idempotency-key');
  }
  return false;
}

export async function parseApiJson<T = Record<string, unknown>>(
  res: Response,
  fallbackError = 'Une erreur serveur est survenue.'
): Promise<{ data: T | null; errorMessage: string | null; code?: string }> {
  let parsed: unknown = null;
  let isHtmlBody = false;
  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  if (contentType.includes('application/json') || contentType.includes('+json')) {
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
  } else {
    try {
      const text = await res.text();
      const trimmed = text.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        parsed = JSON.parse(trimmed);
      } else if (
        contentType.includes('text/html') ||
        /^<!doctype\s+html/i.test(trimmed) ||
        /^<html[\s>]/i.test(trimmed)
      ) {
        isHtmlBody = true;
      }
    } catch {
      parsed = null;
    }
  }

  const record =
    parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  let code = record && typeof record.code === 'string' ? record.code : undefined;

  if (!res.ok) {
    if (res.status === 401 && !code) {
      code = 'AUTH_REQUIRED';
    } else if (res.status === 408 && !code) {
      code = 'NETWORK_TIMEOUT';
    } else if ((res.status === 502 || res.status === 503 || res.status === 504) && !code) {
      code = 'SERVER_UNAVAILABLE';
    }

    const serverMsg =
      record && typeof record.error === 'string' && record.error.trim()
        ? record.error
        : record && typeof record.message === 'string' && record.message.trim()
          ? record.message
          : null;

    const errorMessage = serverMsg || `${fallbackError} (HTTP ${res.status})`;

    if (code && isTerminalAuthError({ code, status: res.status })) {
      const apiErr = new ApiError(errorMessage, res.status, code, parsed);
      notifyTerminalSessionError(apiErr);
    }

    return {
      data: (parsed as T) ?? null,
      errorMessage,
      code,
    };
  }

  if (parsed === null && (isHtmlBody || contentType.includes('text/html'))) {
    return {
      data: null,
      errorMessage:
        'Le service est temporairement indisponible. Veuillez réessayer dans quelques instants.',
      code: 'SERVER_UNAVAILABLE',
    };
  }

  return {
    data: (parsed as T) ?? null,
    errorMessage: null,
    code,
  };
}

export async function apiFetch(input: string, init: ApiFetchOptions = {}): Promise<Response> {
  const { timeoutMs: customTimeoutMs, signal: callerSignal, ...fetchInit } = init;
  const timeoutMs = customTimeoutMs ?? resolveDefaultTimeoutMs(input);

  const controller = new AbortController();
  let timedOut = false;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();

  const user = auth.currentUser;
  const headers = new Headers(fetchInit.headers ?? {});

  if (user) {
    try {
      const token = await user.getIdToken();
      headers.set('Authorization', `Bearer ${token}`);
    } catch (err) {
      clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
      const refreshErr = new ApiError(
        err instanceof Error ? err.message : 'Session expirée. Veuillez vous reconnecter.',
        401,
        'TOKEN_REFRESH_FAILED'
      );
      notifyTerminalSessionError(refreshErr);
      throw refreshErr;
    }
  }

  if (!headers.has('Content-Type') && fetchInit.body && !(fetchInit.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const res = await fetch(input, {
      ...fetchInit,
      headers,
      signal: controller.signal,
    });

    if (res.status === 401 || res.status === 403) {
      const cloned = res.clone();
      void parseApiJson(cloned).catch(() => {});
    }

    return res;
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }

    if (timedOut) {
      throw new ApiError(
        'La demande a expiré. Veuillez vérifier votre connexion et réessayer.',
        408,
        'NETWORK_TIMEOUT'
      );
    }

    if (callerSignal?.aborted) {
      throw new ApiError('La demande a été annulée.', 499, 'REQUEST_ABORTED');
    }

    if (
      err instanceof Error &&
      (err.name === 'AbortError' || err.message.toLowerCase().includes('aborted'))
    ) {
      throw new ApiError('La demande a été annulée.', 499, 'REQUEST_ABORTED');
    }

    throw new ApiError(
      err instanceof Error ? err.message : 'Erreur réseau ou serveur.',
      0,
      'NETWORK_ERROR'
    );
  } finally {
    clearTimeout(timer);
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
}

export interface RetryOptions {
  maxRetries?: number;
  initialDelayMs?: number;
  backoffFactor?: number;
  maxDelayMs?: number;
  forceRetry?: boolean;
  isIdempotent?: boolean;
}

function sleepWithSignal(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(
        new ApiError('La demande a été annulée.', 499, 'REQUEST_ABORTED')
      );
    }

    let timer: NodeJS.Timeout | null = null;

    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(new ApiError('La demande a été annulée.', 499, 'REQUEST_ABORTED'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
  });
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const seconds = Number(headerValue.trim());
  if (!Number.isNaN(seconds) && seconds > 0) {
    return seconds * 1000;
  }
  const dateMs = Date.parse(headerValue);
  if (!Number.isNaN(dateMs) && dateMs > Date.now()) {
    return dateMs - Date.now();
  }
  return null;
}

export async function apiFetchWithRetry(
  input: string,
  init: ApiFetchOptions = {},
  retryOptions: RetryOptions = {}
): Promise<Response> {
  const maxRetries = retryOptions.maxRetries ?? 2;
  const initialDelayMs = retryOptions.initialDelayMs ?? 300;
  const backoffFactor = retryOptions.backoffFactor ?? 2;
  const maxDelayMs = retryOptions.maxDelayMs ?? 10_000;

  const method = (init.method || 'GET').toUpperCase();
  const isIdempotentMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  const hasIdempotencyHeader = hasIdempotencyKeyHeader(init.headers);
  const canRetry =
    isIdempotentMethod ||
    Boolean(init.isIdempotent) ||
    Boolean(retryOptions.isIdempotent) ||
    Boolean(retryOptions.forceRetry) ||
    hasIdempotencyHeader;

  let attempt = 0;
  while (true) {
    try {
      const res = await apiFetch(input, init);

      // Terminal client status codes (400, 401, 403, 404, 409, 413, 422) NEVER retry
      if (
        res.status === 400 ||
        res.status === 401 ||
        res.status === 403 ||
        res.status === 404 ||
        res.status === 409 ||
        res.status === 413 ||
        res.status === 422
      ) {
        return res;
      }

      // Handle 429 Too Many Requests
      if (res.status === 429) {
        const retryAfterMs = parseRetryAfterMs(res.headers.get('Retry-After'));
        if (canRetry && attempt < maxRetries && retryAfterMs !== null) {
          attempt += 1;
          const delay = Math.min(retryAfterMs, maxDelayMs);
          await sleepWithSignal(delay, init.signal);
          continue;
        }
        return res;
      }

      // Handle 502, 503, 504 server errors
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        if (canRetry && attempt < maxRetries) {
          attempt += 1;
          const defaultDelay = initialDelayMs * Math.pow(backoffFactor, attempt - 1);
          const retryAfterMs = parseRetryAfterMs(res.headers.get('Retry-After'));
          const delay = Math.min(
            retryAfterMs !== null ? Math.max(defaultDelay, retryAfterMs) : defaultDelay,
            maxDelayMs
          );
          await sleepWithSignal(delay, init.signal);
          continue;
        }
        return res;
      }

      return res;
    } catch (err) {
      if (init.signal?.aborted) {
        throw err;
      }

      const isRetryableError =
        err instanceof ApiError &&
        (err.code === 'NETWORK_TIMEOUT' || err.code === 'NETWORK_ERROR' || err.code === 'SERVER_UNAVAILABLE');

      if (canRetry && isRetryableError && attempt < maxRetries) {
        attempt += 1;
        const delay = Math.min(
          initialDelayMs * Math.pow(backoffFactor, attempt - 1),
          maxDelayMs
        );
        await sleepWithSignal(delay, init.signal);
        continue;
      }
      throw err;
    }
  }
}

export async function apiJson<T = Record<string, unknown>>(
  input: string,
  init: ApiFetchOptions = {},
  fallbackError = 'Erreur réseau ou serveur.'
): Promise<T> {
  const res = await apiFetchWithRetry(input, init);
  const { data, errorMessage, code } = await parseApiJson<T>(res, fallbackError);
  if (errorMessage) {
    throw new ApiError(errorMessage, res.status, code || 'SERVER_ERROR', data);
  }
  if (data === null) {
    throw new ApiError(fallbackError, res.status, code || 'EMPTY_RESPONSE');
  }
  return data;
}
