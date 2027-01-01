import * as schema from '../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';
import { jwtVerify, importX509, decodeProtectedHeader, decodeJwt } from 'jose';

/**
 * Minimal D1Database interface matching Cloudflare's D1 binding.
 * Used instead of @cloudflare/workers-types which is not installed.
 */
export interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
  exec(sql: string): Promise<D1Result>;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  run(): Promise<D1Result>;
  first<T = unknown>(opts?: {
    type?: 'json' | 'array' | 'number' | 'boolean';
  }): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[] }>;
  raw(): D1PreparedStatement;
}

export interface D1Result {
  success: boolean;
  meta?: {
    duration: number;
    changes: number;
    last_row_id: number | null;
    rows_read: number;
    rows_written: number;
  };
  error?: string;
}

const FIREBASE_PROJECT_ID = (typeof process !== 'undefined' && process.env?.FIREBASE_PROJECT_ID) || 'fahamni-15909';
const FIREBASE_EXPECTED_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const GOOGLE_X509_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

// Cache Google's public keys for 1 hour
let publicKeysCache: { [kid: string]: string } | null = null;
let publicKeysFetchedAt = 0;
const PUBLIC_KEYS_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * Fetch Google's public x509 certificates for Firebase ID token verification.
 * Results are cached for 1 hour. On key-service failure, returns the stale
 * cache (if any) so already-verified tokens continue to work briefly during
 * transient outages rather than failing closed on every request.
 */
const GOOGLE_KEYS_FETCH_TIMEOUT_MS = 5000;

async function fetchGooglePublicKeys(force = false): Promise<{ [kid: string]: string }> {
  const now = Date.now();
  if (!force && publicKeysCache && now - publicKeysFetchedAt < PUBLIC_KEYS_CACHE_TTL_MS) {
    return publicKeysCache;
  }

  try {
    const response = await fetch(GOOGLE_X509_URL as string, {
      signal: AbortSignal.timeout(GOOGLE_KEYS_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch Google public keys: HTTP ${response.status}`);
    }
    const keys: { [kid: string]: string } = await response.json();
    publicKeysCache = keys;
    publicKeysFetchedAt = now;
    return keys;
  } catch (err) {
    // Key service outage: return stale cache if available, otherwise throw
    if (publicKeysCache) {
      return publicKeysCache;
    }
    throw new Error('Unable to retrieve Firebase public keys');
  }
}

/**
 * Clear the cached Firebase public keys.
 * Intended for test use to force a fresh fetch on the next verification.
 */
export function clearFirebasePublicKeysCache() {
  publicKeysCache = null;
  publicKeysFetchedAt = 0;
}

/**
 * Convert Uint8Array to ArrayBuffer (copying only the used portion).
 */
function uint8ArrayToBuffer(arr: Uint8Array): ArrayBuffer {
  return arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) as ArrayBuffer;
}

/**
 * Verify a Firebase ID token using jose. Pins RS256, validates signature and
 * standard claims (iss, aud, exp, iat, auth_time, sub, email_verified).
 */
export interface FirebaseDecodedToken {
  sub: string;
  uid: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
  aud: string;
  iss: string;
  exp: number;
  iat: number;
  auth_time?: number;
  [key: string]: unknown;
}

export async function verifyFirebaseIdToken(token: string): Promise<FirebaseDecodedToken> {
  const invalid = () => {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    return err;
  };

  let header: { alg?: string; kid?: string };
  try {
    header = decodeProtectedHeader(token) as { alg?: string; kid?: string };
  } catch {
    throw invalid();
  }

  if (header.alg !== 'RS256') {
    throw invalid();
  }
  const kid = header.kid;
  if (!kid || typeof kid !== 'string') {
    throw invalid();
  }

  // Resolve public key cert (cached, with stale fallback)
  let keys = await fetchGooglePublicKeys();
  let certPem = keys[kid];
  if (!certPem) {
    keys = await fetchGooglePublicKeys(true);
    certPem = keys[kid];
  }
  if (!certPem) {
    throw invalid();
  }

  let publicKey;
  try {
    publicKey = await importX509(certPem, 'RS256');
  } catch {
    throw invalid();
  }

  let payload: Record<string, unknown>;
  try {
    const result = await jwtVerify(token, publicKey, {
      algorithms: ['RS256'],
      issuer: FIREBASE_EXPECTED_ISSUER,
      audience: FIREBASE_PROJECT_ID,
    });
    payload = result.payload as Record<string, unknown>;
  } catch {
    // Distinguish expired tokens
    let expired = false;
    try {
      const p = decodeJwt(token);
      const nowSec = Math.floor(Date.now() / 1000);
      if (typeof p.exp === 'number' && p.exp <= nowSec) expired = true;
    } catch {
      // ignore
    }
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = expired ? 'auth/id-token-expired' : 'auth/invalid-id-token';
    throw err;
  }

  const sub = payload.sub;
  if (!sub || typeof sub !== 'string' || !sub.trim()) {
    throw invalid();
  }

  const nowSec = Math.floor(Date.now() / 1000);

  const iat = payload.iat;
  if (iat !== undefined && (typeof iat !== 'number' || iat > nowSec + 60)) {
    throw invalid();
  }

  const authTime = payload.auth_time;
  if (authTime !== undefined && (typeof authTime !== 'number' || authTime > nowSec + 60)) {
    throw invalid();
  }

  const email = payload.email;
  if (!email || typeof email !== 'string') {
    throw invalid();
  }
  if (payload.email_verified !== true) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/email-not-verified';
    throw err;
  }

  return {
    sub: sub.trim(),
    uid: sub.trim(),
    email: String(email),
    email_verified: true,
    name: typeof payload.name === 'string' ? payload.name : undefined,
    picture: typeof payload.picture === 'string' ? payload.picture : undefined,
    aud: FIREBASE_PROJECT_ID,
    iss: FIREBASE_EXPECTED_ISSUER,
    exp: typeof payload.exp === 'number' ? payload.exp : 0,
    iat: typeof iat === 'number' ? iat : 0,
    auth_time: typeof authTime === 'number' ? authTime : undefined,
  } as FirebaseDecodedToken;
}

/**
 * Async factory for D1 Drizzle database.
 */
export async function createD1Db(env: { DB: D1Database }) {
  const { drizzle } = await import('drizzle-orm/d1');
  return drizzle(env.DB as unknown as Parameters<typeof drizzle>[0], { schema });
}

export type D1Db = Awaited<ReturnType<typeof createD1Db>>;

/**
 * Create a JSON response with standard headers.
 */
export function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...extraHeaders,
  };
  return new Response(JSON.stringify(data), { status, headers });
}

/**
 * Create an error JSON response.
 */
export function errorResponse(
  message: string,
  status: number,
  code: string,
  extraHeaders?: Record<string, string>
) {
  return jsonResponse(
    { error: message, code },
    status,
    { 'x-error-code': code, ...extraHeaders }
  );
}

/**
 * Extract and verify the Bearer token from the Authorization header.
 * Returns the decoded Firebase token, or throws an error.
 */
export async function authenticateRequest(request: Request): Promise<FirebaseDecodedToken> {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) {
    const err = new Error('Authentication required') as Error & { code?: string; status?: number };
    err.code = 'AUTH_REQUIRED';
    err.status = 401;
    throw err;
  }

  if (!authHeader.startsWith('Bearer ')) {
    const err = new Error('Invalid authorization header format') as Error & {
      code?: string;
      status?: number;
    };
    err.code = 'INVALID_TOKEN';
    err.status = 401;
    throw err;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token || token.length > 8192) {
    const err = new Error('Invalid authentication token') as Error & {
      code?: string;
      status?: number;
    };
    err.code = 'INVALID_TOKEN';
    err.status = 401;
    throw err;
  }

  return verifyFirebaseIdToken(token);
}

/**
 * Check D1 profiles table for account deactivation and token revocation.
 * Returns the authenticated token, or throws an error if the account is
 * deactivated or the session has been revoked.
 */
export async function authenticateRequestWithDb(
  request: Request,
  env: { DB: D1Database }
): Promise<FirebaseDecodedToken> {
  const token = await authenticateRequest(request);
  const db = await createD1Db(env);

  let [profile] = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, token.uid))
    .limit(1);

  if (!profile) {
    const email = token.email.trim().toLowerCase();
    const [emailOwner] = await db
      .select()
      .from(schema.profiles)
      .where(eq(schema.profiles.email, email))
      .limit(1);

    if (emailOwner && emailOwner.uid !== token.uid) {
      const err = new Error('Authentication failed') as Error & { code?: string; status?: number };
      err.code = 'IDENTITY_EMAIL_CONFLICT';
      err.status = 409;
      throw err;
    }

    const displayName = token.name?.trim() || email.split('@')[0] || 'Student';
    try {
      // NOTE (D1 audit): Cloudflare D1 has no real BEGIN/COMMIT transactions
      // (drizzle-d1 only exposes db.batch). Both inserts here are independent
      // (keyed by token.uid), so they could be a db.batch, but the transaction
      // is kept for atomic profile + student-profile creation on retry.
      await db.transaction(async (tx) => {
        // Insert profile without overwriting an existing account.
        await tx.insert(schema.profiles).values({
          uid: token.uid,
          email,
          fullName: displayName,
          arabicName: '',
          avatarUrl: token.picture ?? null,
          role: 'STUDENT',
          preferredLang: 'ar',
          isActive: true,
        }).onConflictDoNothing({ target: schema.profiles.uid });

        // Insert student profile in the same transaction; idempotent on retry.
        await tx.insert(schema.studentProfiles).values({
          profileUid: token.uid,
        }).onConflictDoNothing({ target: schema.studentProfiles.profileUid });
      });
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.includes('UNIQUE') || msg.includes('constraint')) {
        const [emailOwnerNow] = await db
          .select({ uid: schema.profiles.uid })
          .from(schema.profiles)
          .where(eq(schema.profiles.email, email))
          .limit(1);
        if (emailOwnerNow && emailOwnerNow.uid !== token.uid) {
          const err2 = new Error('Authentication failed') as Error & { code?: string; status?: number };
          err2.code = 'IDENTITY_EMAIL_CONFLICT';
          err2.status = 409;
          throw err2;
        }
      } else {
        throw err;
      }
    }

    [profile] = await db
      .select()
      .from(schema.profiles)
      .where(eq(schema.profiles.uid, token.uid))
      .limit(1);

    if (!profile) {
      const err = new Error('Authentication failed') as Error & { code?: string; status?: number };
      err.code = 'ACCOUNT_PROVISION_FAILED';
      err.status = 500;
      throw err;
    }
  }

  const [studentProfile] = await db
    .select()
    .from(schema.studentProfiles)
    .where(eq(schema.studentProfiles.profileUid, token.uid))
    .limit(1);

  if (!studentProfile) {
    await db.insert(schema.studentProfiles).values({
      profileUid: token.uid,
    }).onConflictDoNothing({ target: schema.studentProfiles.profileUid });
  }

  if (!profile.isActive) {
    const err = new Error('Authentication failed') as Error & { code?: string; status?: number };
    err.code = 'ACCOUNT_DEACTIVATED';
    err.status = 403;
    throw err;
  }

  const tokensRevokedAt = profile.tokensRevokedAt;
  if (tokensRevokedAt) {
    const revokedMs = typeof tokensRevokedAt === 'string' ? Date.parse(tokensRevokedAt) : 0;
    const tokenIatMs = (typeof token.iat === 'number' ? token.iat : 0) * 1000;
    if (Number.isFinite(revokedMs) && tokenIatMs < revokedMs) {
      const err = new Error('Authentication failed') as Error & { code?: string; status?: number };
      err.code = 'SESSION_REVOKED';
      err.status = 401;
      throw err;
    }
  }

  return token;
}

/**
 * Authoritative admin check: loads the caller's profile from D1 and rejects
 * non-admin or inactive accounts. Does not rely on (unverified) token claims.
 */
export async function requireAdmin(
  context: { env: { DB: D1Database } },
  token: FirebaseDecodedToken
): Promise<void> {
  const db = await createD1Db(context.env);
  const [profile] = await db
    .select()
    .from(schema.profiles)
    .where(eq(schema.profiles.uid, token.uid))
    .limit(1);

  if (!profile || !profile.isActive) {
    const err = new Error('Authentication failed') as Error & { code?: string; status?: number };
    err.code = 'AUTH_FAILED';
    err.status = 401;
    throw err;
  }

  if (profile.role !== 'ADMIN') {
    const err = new Error('Admin access required.') as Error & { code?: string; status?: number };
    err.code = 'ADMIN_REQUIRED';
    err.status = 403;
    throw err;
  }

  const tokensRevokedAt = profile.tokensRevokedAt;
  if (tokensRevokedAt) {
    const revokedMs = typeof tokensRevokedAt === 'string' ? Date.parse(tokensRevokedAt) : 0;
    const tokenIatMs = (typeof token.iat === 'number' ? token.iat : 0) * 1000;
    if (Number.isFinite(revokedMs) && tokenIatMs < revokedMs) {
      const err = new Error('Authentication failed') as Error & { code?: string; status?: number };
      err.code = 'SESSION_REVOKED';
      err.status = 401;
      throw err;
    }
  }
}

/**
 * Parse JSON body from request.
 */
export const DEFAULT_JSON_BODY_LIMIT_BYTES = 256 * 1024;

function bodyLimitError(limit: number, message: string): Error & { code?: string; status?: number } {
  const err = new Error(message) as Error & { code?: string; status?: number };
  err.code = 'PAYLOAD_TOO_LARGE';
  err.status = 413;
  return err;
}

function jsonTypeError(): Error & { code?: string; status?: number } {
  const err = new Error('Content-Type must be application/json') as Error & { code?: string; status?: number };
  err.code = 'INVALID_CONTENT_TYPE';
  err.status = 415;
  return err;
}

/**
 * Read a request body with a hard byte cap, streaming so large/unknown-length
 * bodies cannot allocate unbounded memory.
 */
async function readBodyLimited(request: Request, limit: number): Promise<string> {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (!Number.isFinite(declared) || declared < 0) {
      throw bodyLimitError(limit, 'Invalid Content-Length.');
    }
    if (declared > limit) {
      throw bodyLimitError(limit, `Request body exceeds ${limit} bytes.`);
    }
  }

  if (typeof request.body === 'object' && request.body !== null && typeof request.body.getReader === 'function') {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) {
          try { await reader.cancel(); } catch { /* ignore */ }
          throw bodyLimitError(limit, `Request body exceeds ${limit} bytes.`);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }
    return new TextDecoder('utf-8').decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
  }

  return await request.text();
}

/**
 * Parse a bounded JSON body from a Cloudflare request.
 * Enforces Content-Type (415), declared Content-Length (413), and a streaming
 * byte cap that also applies when Content-Length is missing or inaccurate.
 */
export async function parseJsonBody<T = Record<string, unknown>>(
  request: Request,
  options?: { maxBytes?: number }
): Promise<T> {
  const contentType = request.headers.get('content-type') || '';
  const mediaType = contentType.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    throw jsonTypeError();
  }

  const limit = options?.maxBytes ?? DEFAULT_JSON_BODY_LIMIT_BYTES;
  const raw = await readBodyLimited(request, limit);

  try {
    return JSON.parse(raw) as T;
  } catch {
    const err = new Error('Invalid JSON body') as Error & { code?: string; status?: number };
    err.code = 'INVALID_JSON';
    err.status = 400;
    throw err;
  }
}
/**
 * Get a URL query parameter value from the request URL.
 */
export function getUrlParam(request: Request, name: string): string | null {
  const url = new URL(request.url);
  return url.searchParams.get(name);
}


