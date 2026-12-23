import * as schema from '../../src/db/schema.d1.ts';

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

const FIREBASE_PROJECT_ID = 'fahamni-app';
const FIREBASE_EXPECTED_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const GOOGLE_X509_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

// Cache Google's public keys for 1 hour
let publicKeysCache: { [kid: string]: string } | null = null;
let publicKeysFetchedAt = 0;
const PUBLIC_KEYS_CACHE_TTL_MS = 60 * 60 * 1000;

/**
 * Fetch Google's public x509 certificates for Firebase ID token verification.
 * Results are cached for 1 hour.
 */
async function fetchGooglePublicKeys(): Promise<{ [kid: string]: string }> {
  const now = Date.now();
  if (publicKeysCache && now - publicKeysFetchedAt < PUBLIC_KEYS_CACHE_TTL_MS) {
    return publicKeysCache;
  }

  const response = await fetch(GOOGLE_X509_URL as string);
  if (!response.ok) {
    throw new Error(`Failed to fetch Google public keys: HTTP ${response.status}`);
  }
  const keys: { [kid: string]: string } = await response.json();
  publicKeysCache = keys;
  publicKeysFetchedAt = now;
  return keys;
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
  const tbsStart = pos;
  const tbsEnd = pos + tbsLen;

  // version [0] EXPLICIT (optional, present in Google certs)
  if (pos < tbsEnd && data[pos] === 0xa0) {
    pos++; // tag 0xA0
    readLength(); // length
    // version INTEGER
    expectTag(0x02);
    readLength();
    while (data[pos] === 0) pos++; // skip leading zero bytes
    pos++; // skip value byte(s)
  }

  // serialNumber INTEGER
  expectTag(0x02);
  readLength();
  while (data[pos] === 0) pos++; // skip leading zero bytes
  pos++; // skip value byte(s)

  // signature AlgorithmIdentifier ::= SEQUENCE
  expectTag(0x30);
  readLength();

  // issuer Name ::= SEQUENCE
  expectTag(0x30);
  readLength();

  // validity ::= SEQUENCE (two Time values)
  expectTag(0x30);
  readLength();

  // subject Name ::= SEQUENCE
  expectTag(0x30);
  readLength();

  // subjectPublicKeyInfo SubjectPublicKeyInfo ::= SEQUENCE
  const spkiStart = pos;
  expectTag(0x30);
  const spkiLen = readLength();
  const spkiBytes = data.slice(spkiStart, spkiStart + 2 + spkiLen);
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
 */
export interface FirebaseDecodedToken {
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
 * Returns the decoded token payload on success, throws on failure.
 */
export async function verifyFirebaseIdToken(token: string): Promise<FirebaseDecodedToken> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    const err = new Error('Invalid ID token format') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Decode header to get kid and algorithm
  let header: { alg?: string; kid?: string; typ?: string };
  try {
    const headerJson = new TextDecoder().decode(base64urlDecode(parts[0]));
    header = JSON.parse(headerJson);
  } catch {
    const err = new Error('Invalid ID token header') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  if (header.alg !== 'RS256') {
    const err = new Error('Unsupported ID token algorithm') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  const kid = header.kid;
  if (!kid) {
    const err = new Error('Missing key ID in ID token header') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Decode payload
  let payload: FirebaseDecodedToken;
  try {
    const payloadJson = new TextDecoder().decode(base64urlDecode(parts[1]));
    payload = JSON.parse(payloadJson);
  } catch {
    const err = new Error('Invalid ID token payload') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Verify claims
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    const err = new Error('ID token expired') as Error & { code?: string };
    err.code = 'auth/id-token-expired';
    throw err;
  }
  if (payload.iat && payload.iat > nowSec + 60) {
    const err = new Error('ID token issued in the future') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    const err = new Error('ID token audience mismatch') as Error & { code?: string };
    err.code = 'auth/argument-error';
    throw err;
  }
  if (!payload.iss || payload.iss !== FIREBASE_EXPECTED_ISSUER) {
    const err = new Error('ID token issuer mismatch') as Error & { code?: string };
    err.code = 'auth/argument-error';
    throw err;
  }
  if (!payload.uid || typeof payload.uid !== 'string' || !payload.uid.trim()) {
    const err = new Error('ID token missing subject UID') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  // Verify signature using Google's public keys
  const keys = await fetchGooglePublicKeys();
  const certPem = keys[kid];
  if (!certPem) {
    const err = new Error('Public key not found for kid') as Error & { code?: string };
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
    const err = new Error('ID token signature verification failed') as Error & { code?: string };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  if (!payload.email || payload.email_verified !== true) {
    const err = new Error('Email not verified') as Error & { code?: string };
    err.code = 'auth/email-not-verified';
    throw err;
  }

  return payload;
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
 * Parse JSON body from request.
 */
export async function parseJsonBody<T = Record<string, unknown>>(
  request: Request
): Promise<T> {
  const contentType = request.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    const err = new Error('Content-Type must be application/json') as Error & {
      code?: string;
      status?: number;
    };
    err.code = 'INVALID_CONTENT_TYPE';
    err.status = 400;
    throw err;
  }
  try {
    return (await request.json()) as T;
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

/**
 * Get a path segment from the request URL.
 * segments[0] = 'api', segments[1] = resource, segments[2] = param value
 */
export function getPathParam(request: Request, index: number): string | null {
  const url = new URL(request.url);
  const segments = url.pathname.split('/').filter(Boolean);
  if (index >= 0 && index < segments.length) {
    return segments[index];
  }
  return null;
}
