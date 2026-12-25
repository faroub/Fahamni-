// Pages middleware types (local, since @cloudflare/workers-types is not installed)
export interface PagesFunctionContext {
  request: Request;
  env: Record<string, unknown>;
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  next(): Promise<Response>;
}

export interface MiddlewareHandler {
  (context: PagesFunctionContext, next: () => Promise<Response>): Promise<Response | void>;
}

// CORS configuration - must match the app's allowed origins
const ALLOWED_ORIGINS = new Set<string>([
  'https://fahamni.pages.dev',
  'https://fahamni-1us.pages.dev',
  'https://www.fahamni.dz',
  'https://fahamni.dz',
]);

// In development, allow localhost
if (typeof process !== 'undefined' && process.env && process.env.NODE_ENV !== 'production') {
  ALLOWED_ORIGINS.add('http://localhost:5173');
  ALLOWED_ORIGINS.add('http://localhost:3000');
  ALLOWED_ORIGINS.add('http://127.0.0.1:5173');
  ALLOWED_ORIGINS.add('http://127.0.0.1:3000');
}

const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const ALLOWED_HEADERS = [
  'authorization',
  'content-type',
  'idempotency-key',
  'x-admin-confirm',
  'x-requested-with',
];

export const onRequest = async (
  context: PagesFunctionContext,
  nextArg?: () => Promise<Response>
): Promise<Response> => {
  const request = context.request;
  const origin = request.headers.get('origin') || '';

  // Pages Functions passes `next` as the second argument; fall back to
  // context.next for runtimes that bind it on the context object.
  const next = (typeof nextArg === 'function')
    ? nextArg
    : (typeof (context as any).next === 'function'
        ? (context as any).next.bind(context)
        : undefined);

  if (!next) {
    return new Response('Internal error: no continuation handler.', { status: 500 });
  }

  // Handle CORS preflight
  if (request.method === 'OPTIONS') {
    const isAllowedOrigin = ALLOWED_ORIGINS.has(origin) || origin === '';
    const headers: Record<string, string> = {
      'access-control-max-age': '86400',
      'access-control-allow-methods': ALLOWED_METHODS.join(', '),
      'access-control-allow-headers': ALLOWED_HEADERS.join(', '),
      vary: 'Origin',
    };
    if (isAllowedOrigin) {
      headers['access-control-allow-origin'] = origin;
      headers['access-control-allow-credentials'] = 'true';
    }
    headers['x-content-type-options'] = 'nosniff';
    headers['x-frame-options'] = 'DENY';
    headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
    return new Response(null, { status: 204, headers });
  }

  // Set CORS headers on all responses
  const response = await next();

  if (ALLOWED_ORIGINS.has(origin)) {
    response.headers.set('access-control-allow-origin', origin);
    response.headers.set('access-control-allow-credentials', 'true');
  }

  response.headers.set('vary', 'Origin');
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  response.headers.set('x-frame-options', 'DENY');
  response.headers.set('cross-origin-opener-policy', 'same-origin-allow-popups');
  response.headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  response.headers.set(
    'permissions-policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()'
  );
  response.headers.set(
    'content-security-policy',
    "default-src 'self'; base-uri 'self'; object-src 'none'; script-src 'self' https://apis.google.com https://www.gstatic.com https://*.google.com https://*.firebaseapp.com https://cdn.jsdelivr.net https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net; img-src 'self' data: blob: https:; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://securetoken.googleapis.com https://identitytoolkit.googleapis.com https://*.google.com https://*.gstatic.com https://cdn.jsdelivr.net https://cloudflareinsights.com; worker-src 'self' blob:; frame-src 'self' blob: data: https://*.firebaseapp.com https://accounts.google.com https://*.google.com; frame-ancestors 'none'; form-action 'self'; upgrade-insecure-requests"
  );

  return response;
};

export { ALLOWED_ORIGINS, ALLOWED_METHODS, ALLOWED_HEADERS };
