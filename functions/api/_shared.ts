import * as schema from '../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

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

const FIREBASE_PROJECT_ID = 'fahamni-15909';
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
 * Base64url decode a string to bytes.
 */
function base64urlDecode(input: string): Uint8Array {
  let base64 = input.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Convert Uint8Array to ArrayBuffer (copying only the used portion).
 */
function uint8ArrayToBuffer(arr: Uint8Array): ArrayBuffer {
  return arr.buffer.slice(arr.byteOffset, arr.byteOffset + arr.byteLength) as ArrayBuffer;
}

/**
 * Parse a PEM-encoded X.509 certificate and extract the SPKI (SubjectPublicKeyInfo)
 * in DER format for use with crypto.subtle.importKey.
 *
 * Walks the Certificate DER structure:
 *   Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm, signatureValue }
 *   TBSCertificate ::= SEQUENCE { ..., subjectPublicKeyInfo SubjectPublicKeyInfo }
 *   SubjectPublicKeyInfo ::= SEQUENCE { algorithm, subjectPublicKey }
 *
 * Google's Firebase certificates are RSA 2048 with a consistent structure.
 */
function extractSpkiFromCert(pemCert: string): ArrayBuffer {
  const pemHeader = '-----BEGIN CERTIFICATE-----';
  const pemFooter = '-----END CERTIFICATE-----';
  const pemStart = pemCert.indexOf(pemHeader);
  const pemEnd = pemCert.indexOf(pemFooter, pemStart);
  if (pemStart === -1 || pemEnd === -1) {
    throw new Error('Invalid PEM certificate format');
  }
  const b64 = pemCert.slice(pemStart + pemHeader.length, pemEnd).replace(/\s/g, '');
  const binary = atob(b64);
  const data = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    data[i] = binary.charCodeAt(i);
  }

  let pos = 0;
  function readByte(): number {
    return data[pos++];
  }
  function readLength(): number {
    const b = readByte();
    if (b < 0x80) return b;
    const n = b & 0x7f;
    let len = 0;
    for (let i = 0; i < n; i++) {
      len = (len << 8) | readByte();
    }
    return len;
  }
  function expectTag(tag: number) {
    const t = readByte();
    if (t !== tag) {
      throw new Error(
        `Expected DER tag 0x${tag.toString(16)}, got 0x${t.toString(16)} at offset ${pos - 1}`
      );
    }
  }

  // Certificate ::= SEQUENCE
  expectTag(0x30);
  readLength(); // outer length (ignored)

  // TBSCertificate ::= SEQUENCE
  expectTag(0x30);
  const tbsLen = readLength();
  const tbsEnd = pos + tbsLen;

  // version [0] EXPLICIT (optional, present in Google certs)
  if (pos < tbsEnd && data[pos] === 0xa0) {
    pos++; // tag 0xA0
    const verLen = readLength();
    pos += verLen; // skip version value
  }

  // serialNumber INTEGER
  expectTag(0x02);
  const serialLen = readLength();
  pos += serialLen; // skip serial number value

  // signature AlgorithmIdentifier ::= SEQUENCE
  expectTag(0x30);
  const sigAlgLen = readLength();
  pos += sigAlgLen; // skip AlgorithmIdentifier content

  // issuer Name ::= SEQUENCE
  expectTag(0x30);
  const issuerLen = readLength();
  pos += issuerLen; // skip issuer content

  // validity ::= SEQUENCE (two Time values)
  expectTag(0x30);
  const validityLen = readLength();
  pos += validityLen; // skip validity content

  // subject Name ::= SEQUENCE
  expectTag(0x30);
  const subjectLen = readLength();
  pos += subjectLen; // skip subject content

  // subjectPublicKeyInfo SubjectPublicKeyInfo ::= SEQUENCE
  const spkiStart = pos;
  expectTag(0x30);
  const spkiLen = readLength();
  const spkiEnd = pos + spkiLen;
  const spkiBytes = data.slice(spkiStart, spkiEnd);
  return uint8ArrayToBuffer(spkiBytes);
}

/**
 * Import an RSA public key from SPKI DER format.
 */
async function importRs256PublicKey(spkiDer: ArrayBuffer): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'spki',
    spkiDer,
    { name: 'RSASSA-PKCS1-v1_5', hash: { name: 'SHA-256' } },
    true,
    ['verify']
  );
}

/**
 * Firebase ID token claims.
 * Firebase ID tokens use the `sub` claim for the user ID, not `uid`.
 * The `uid` field is derived from `sub` for compatibility with callers.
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
/**
 * Verify a Firebase ID token cryptographically and validate claims.
 * Verifies the RS256 signature BEFORE trusting any claims, then checks
 * sub, aud, iss, exp, iat, auth_time, and email_verified.
 * Returns the decoded token payload on success, throws on failure.
 * Error messages are generic to avoid leaking token internals.
 */
export async function verifyFirebaseIdToken(token: string): Promise<FirebaseDecodedToken> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Decode header to get kid and algorithm
  let header: { alg?: string; kid?: string; typ?: string };
  try {
    const headerJson = new TextDecoder().decode(base64urlDecode(parts[0]));
    header = JSON.parse(headerJson);
  } catch {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  if (header.alg !== 'RS256') {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  const kid = header.kid;
  if (!kid || typeof kid !== 'string') {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Decode payload
  let payload: Record<string, unknown>;
  try {
    const payloadJson = new TextDecoder().decode(base64urlDecode(parts[1]));
    payload = JSON.parse(payloadJson);
  } catch {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // --- Verify RS256 signature FIRST (before trusting any claims) ---
  let keys = await fetchGooglePublicKeys();
  let certPem = keys[kid];
  if (!certPem) {
    // Key rotation: force one refresh before rejecting an unknown kid.
    keys = await fetchGooglePublicKeys(true);
    certPem = keys[kid];
  }
  if (!certPem) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  const spkiDer = extractSpkiFromCert(certPem);
  const publicKey = await importRs256PublicKey(spkiDer);

  const signingInput = `${parts[0]}.${parts[1]}`;
  const signature = base64urlDecode(parts[2]);

  const valid = await crypto.subtle.verify(
    { name: 'RSASSA-PKCS1-v1_5', hash: { name: 'SHA-256' } },
    publicKey,
    uint8ArrayToBuffer(signature),
    new TextEncoder().encode(signingInput)
  );

  if (!valid) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // --- Claims are now trustworthy because the signature is valid ---

  // Validate subject (Firebase uses `sub`, not `uid`)
  const sub = payload.sub;
  if (!sub || typeof sub !== 'string' || !sub.trim()) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Validate audience
  const aud = payload.aud;
  if (!aud || typeof aud !== 'string' || aud !== FIREBASE_PROJECT_ID) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Validate issuer
  const iss = payload.iss;
  if (!iss || typeof iss !== 'string' || iss !== FIREBASE_EXPECTED_ISSUER) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Validate expiration
  const nowSec = Math.floor(Date.now() / 1000);
  const exp = payload.exp;
  if (!exp || typeof exp !== 'number' || exp <= nowSec) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/id-token-expired';
    throw err;
  }

  // Validate issued-at (not in the future, with 60s clock tolerance)
  const iat = payload.iat;
  if (iat !== undefined && (typeof iat !== 'number' || iat > nowSec + 60)) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Validate auth-time (not in the future)
  const authTime = payload.auth_time;
  if (authTime !== undefined && (typeof authTime !== 'number' || authTime > nowSec + 60)) {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Validate email is present and verified
  const email = payload.email;
  if (!email || typeof email !== 'string') {
    const err = new Error('Invalid ID token') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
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
    exp: exp as number,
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


