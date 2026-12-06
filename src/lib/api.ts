import { auth } from './firebase';

export class ApiError extends Error {
  status: number;
  code?: string;
  payload?: unknown;

  constructor(message: string, status: number, code?: string, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export const DEFAULT_API_TIMEOUT_MS = 60_000;
export const SHORT_API_TIMEOUT_MS = 10_000;

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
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
  const code = record && typeof record.code === 'string' ? record.code : undefined;

  if (!res.ok) {
    const serverMsg =
      record && typeof record.error === 'string' && record.error.trim()
        ? record.error
        : record && typeof record.message === 'string' && record.message.trim()
          ? record.message
          : null;
    return {
      data: (parsed as T) ?? null,
      errorMessage: serverMsg || `${fallbackError} (HTTP ${res.status})`,
      code,
    };
  }

  if (parsed === null && (isHtmlBody || contentType.includes('text/html'))) {
    return {
      data: null,
      errorMessage:
        'Le service est temporairement indisponible. Veuillez réessayer dans quelques instants.',
      code: 'SERVICE_UNAVAILABLE',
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
      throw new ApiError(
        err instanceof Error ? err.message : 'Session expirée. Veuillez vous reconnecter.',
        401,
        'TOKEN_REFRESH_FAILED'
      );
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

export async function apiJson<T = Record<string, unknown>>(
  input: string,
  init: ApiFetchOptions = {},
  fallbackError = 'Erreur réseau ou serveur.'
): Promise<T> {
  const res = await apiFetch(input, init);
  const { data, errorMessage, code } = await parseApiJson<T>(res, fallbackError);
  if (errorMessage) {
    throw new ApiError(errorMessage, res.status, code, data);
  }
  if (data === null) {
    throw new ApiError(fallbackError, res.status, code);
  }
  return data;
}
