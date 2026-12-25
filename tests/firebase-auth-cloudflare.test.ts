import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  verifyFirebaseIdToken,
  authenticateRequestWithDb,
  FirebaseDecodedToken,
  clearFirebasePublicKeysCache,
} from '../functions/api/_shared.ts';

const FIREBASE_PROJECT_ID = 'fahamni-15909';
const FIREBASE_EXPECTED_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];

async function runTest(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push({ name, passed: true, details: 'ok' });
    console.log(`PASS: ${name}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, details: msg });
    console.error(`FAIL: ${name} — ${msg}`);
  }
}

// ---------------------------------------------------------------------------
// RSA key pair for signing test Firebase ID tokens
// ---------------------------------------------------------------------------
const TEST_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDCTCCAfGgAwIBAgIUblHyGPOyVRc9i8Mvfw6njZPtlckwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJdGVzdC1jZXJ0MB4XDTI2MTIyMzIxNTUzNVoXDTM2MTIy
MDIxNTUzNVowFDESMBAGA1UEAwwJdGVzdC1jZXJ0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAstmleNzy4USalCvW5S53Z/H1BIFfDQ2UZaktenA8JWQ7
wVNGzYrB6gGC3KoL/4hDt4l/+P5p3NDtPPZoY611eCGwaN+Pb6YZxj50rR1dd9J/
HdY2EKDAwpCfXk4rgEmprIMg7ajOLZB9ENL2/qH0GkEJa/Mn9uunfylEA8bNMSrS
B2OaAaKdYDajSzhNXToPAEP9GKZLmsmlb/S9zkGjzxcvifXvuB+H05C5WrNRAjDv
r6wY3W1veVnxbOdUNsGO5yb8T3Niw5E9dijTL8NJCF3dHzHKzBRY+rw3eGtd+qfi
CxR535QZir/aG2LQ1NMyv+HV5GKpppuqt+tZ2DCxwQIDAQABo1MwUTAdBgNVHQ4E
FgQUG40/KFnNIVnxkADr5vfC4LGvkhswHwYDVR0jBBgwFoAUG40/KFnNIVnxkADr
5vfC4LGvkhswDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAjCdI
IncIssRpYwO6B4pF1B0WGf01DdpWN8jwq82R4ke5YnL7gln1+D74oeu0GUOh6Cc2
9eDL7GPSlAremh6f68U6VLXBq3gwrZsKAxtqDb7il6DtFQGpU1z6XdKsa1DTWDwt
7eOvkuYauXuiZ2LN/hHYFYsIB7//qfrI+g8HoR1TvSZnc0qdjtyrGxSOBtP3UrXP
Briohe+f2F0mZxz/VNJne0fHaWyttGYE0+n5W17tW0zjIUq+jjr9AYAWYWwKyV1N
Pv3s7j1DldwtLZWbvJNcqRIdc4dw3Nv7BWhK4V9wtPkn71SbmY1M/eMiJ8z5RqOP
qxxk+ud7hLNzzPNb6w==
-----END CERTIFICATE-----`;

const TEST_PRIVATE_KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCy2aV43PLhRJqU
K9blLndn8fUEgV8NDZRlqS16cDwlZDvBU0bNisHqAYLcqgv/iEO3iX/4/mnc0O08
9mhjrXV4IbBo349vphnGPnStHV130n8d1jYQoMDCkJ9eTiuASamsgyDtqM4tkH0Q
0vb+ofQaQQlr8yf266d/KUQDxs0xKtIHY5oBop1gNqNLOE1dOg8AQ/0YpkuayaVv
9L3OQaPPFy+J9e+4H4fTkLlas1ECMO+vrBjdbW95WfFs51Q2wY7nJvxPc2LDkT12
KNMvw0kIXd0fMcrMFFj6vDd4a136p+ILFHnflBmKv9obYtDU0zK/4dXkYqmmm6q3
61nYMLHBAgMBAAECggEAE3UQhqbJo6PyNIwqa7Io772H0Zl+LO4ycUw89DTmo44V
NCc/rNfbgyjumDFwbw3fiXBOOa6lTLkhaNWeg2LubzHXE9Rn3JZ+TQN5b7tMnQm2
UO7U4Jfkhfue4u8agMaYIiT9PZh09HRjhCOMwc9TvlF0rsem1uWfSiXD+QHf9pO1
InCw343bY0XjGth20D7/+eNUaLaYmpTEYDZ+fZJZJ8vAwuTS6LEULJOOMD7jHPeS
DCEgNBjjfdCAHc/t5++XRReoJISb0hcGOKiimULx9rkNniL2KgxOXlWTO4EyJQPd
sZVTvK3cUmkmQ+3AB1ft2UsrKNI6YRCQuncD11OwOwKBgQDn9gv/v59qQNz8rJmS
dOAfVjoK8DD4JMMlaBJZ0Llkq8O3pBEdQpfSZcqLHFvmcSHXKYOQrmF12vHl0Dqq
0sMHG+C7c0yc2lazKCoNBhZXLTqNifhv9VJNUwZEHys9RBCASxTPq48UJF1PWGE8
QKMD++iEbKQ0o67gLoKItz+mKwKBgQDFYo+GqypVL6Qzc1DJHNb/uVXnvnD1Rk5A
tMw6x84zRaSbTrkHzt6NB5KtPIBoTciSKiNr42QBkIX1BCiKKF4LJ1IbDqS6sgeS
v3Md0t9dqwk1E+58tBGB3/PkHzGlg5ZVRMhH+LruHIpWQM/495mZp3JGAh8nwBOz
wO864cbdwwKBgQC6ISlHsw/MRvgMmMMyTi55dstkc5AXzgf5QCVZhK7/JQULms9Q
11rULXH1ZnAn3af16w3zTrpNw75PVmN9J1nvnmMah052nozrfdMgWD4c/eH6KTf9
PrEn8vMYPpqHstI64AR3D4bj9roZLSX5HzSvwbe2ayboRl/Q7AE6izC7uQKBgCaz
ppSvJwPA7Z8w8xwbzYQioNdpndhZyqohSRIVbzbaZuYUz27afwSEAZx6CmtpJPST
0pIq6cbswXdDM3ezZo0lTpIDkwUQNy/s3fNxD17cVFfV6qME45HliXqnKyLa5DUf
4W1LNcvOSMmUt7KHSdS44k0byWQP400RfVa8QjPlAoGBAIJrfxViUHkRCo9w/ejf
b/jZOA3ZqyPpadKFGQBjL/ciEee9lrKdves2rbmsmtHYkpm6qAmE2KTSa7FqDRL+
9Z/Pg4mu6Ub3Ern+ARP6e3U1trx45q7tifrHctseZBHiL6lg+54y99GEP0yOrsFd
8gORjqBuJW7TrftsKPvSl7lP
-----END PRIVATE KEY-----`;

let testPrivateKey: crypto.KeyObject;
let testPublicKeyPem: string;

function setupRsaKeys() {
  testPrivateKey = crypto.createPrivateKey(TEST_PRIVATE_KEY_PEM);
  testPublicKeyPem = TEST_CERT_PEM;
}

// ---------------------------------------------------------------------------
// JWT helpers
// ---------------------------------------------------------------------------
function base64urlEncode(input: string | Uint8Array): string {
  const buf = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function signRs256Jwt(payload: Record<string, unknown>, nowSec: number): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' };
  const headerB64 = base64urlEncode(JSON.stringify(header));
  const payloadB64 = base64urlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), testPrivateKey);
  const sigB64 = base64urlEncode(signature);
  return `${signingInput}.${sigB64}`;
}

function makeValidToken(nowSec: number, overrides: Record<string, unknown> = {}): string {
  const payload: Record<string, unknown> = {
    sub: `test-uid-${crypto.randomUUID()}`,
    aud: FIREBASE_PROJECT_ID,
    iss: FIREBASE_EXPECTED_ISSUER,
    exp: nowSec + 3600,
    iat: nowSec - 5,
    auth_time: nowSec - 10,
    email: `user-${crypto.randomUUID()}@fahamni.test`,
    email_verified: true,
    ...overrides,
  };
  return signRs256Jwt(payload, nowSec);
}

// ---------------------------------------------------------------------------
// Mock fetch for Google x509 public keys
// ---------------------------------------------------------------------------
function setMockKeys(keys: { [kid: string]: string }) {
  mockKeys = keys;
  clearFirebasePublicKeysCache();
}

let mockKeys: { [kid: string]: string } | null = null;
let fetchShouldFail = false;

const originalFetch = globalThis.fetch;

function installMockFetch() {
  const mockFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (url.includes('googleapis.com/robot/v1/metadata/x509')) {
      if (fetchShouldFail) {
        throw new Error('Network error');
      }
      if (!mockKeys) {
        return new Response(JSON.stringify({}), { status: 404 });
      }
      return new Response(JSON.stringify(mockKeys), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return originalFetch(input as any, init as any);
  };
  (globalThis as { fetch?: typeof mockFetch }).fetch = mockFetch;
}

function uninstallMockFetch() {
  globalThis.fetch = originalFetch;
}

// ---------------------------------------------------------------------------
// Mock D1 database for authenticateRequestWithDb
// ---------------------------------------------------------------------------
interface MockProfile {
    uid: string;
    is_active: number; // 0 or 1 (SQLite boolean)
    tokens_revoked_at: string | null;
}

class MockD1PreparedStatement {
  private boundValues: unknown[] = [];
  private profileResult: MockProfile | null;

  constructor(profileResult: MockProfile | null) {
    this.profileResult = profileResult;
  }

  bind(...values: unknown[]) {
    this.boundValues = values;
    return this;
  }

  async run() {
    return { success: true, meta: { changes: 1 } };
  }

  async first() {
    return this.profileResult ?? null;
  }

  async all() {
    return { results: this.profileResult ? [this.profileToRowArray(this.profileResult)] : [] };
  }

  raw() {
    return this.profileResult ? [this.profileToRowArray(this.profileResult)] : [];
  }

  private profileToRowArray(p: MockProfile): unknown[] {
    return [
      p.uid,
      `${p.uid}@fahamni.test`,
      'Test User',
      '',
      null,
      'STUDENT',
      'ar',
      p.is_active,
      p.tokens_revoked_at,
      new Date().toISOString(),
      new Date().toISOString(),
    ];
  }
}

class MockD1Database {
  private profileResult: MockProfile | null = null;

  prepare(sql: string) {
    return new MockD1PreparedStatement(this.profileResult);
  }

  async batch() {
    return [];
  }

  async exec() {
    return { success: true };
  }

  setProfileResult(profile: MockProfile | null) {
    this.profileResult = profile;
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

async function testValidToken() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec);
  const decoded = await verifyFirebaseIdToken(token);

  assert.strictEqual(typeof decoded.sub, 'string');
  assert.strictEqual(decoded.sub.length > 0, true);
  assert.strictEqual(decoded.uid, decoded.sub);
  assert.strictEqual(decoded.aud, FIREBASE_PROJECT_ID);
  assert.strictEqual(decoded.iss, FIREBASE_EXPECTED_ISSUER);
  assert.strictEqual(decoded.email_verified, true);
  assert.strictEqual(typeof decoded.email, 'string');
  assert.ok(decoded.exp > nowSec);
}

async function testInvalidSignature() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  // Sign with a different key
  const { privateKey: wrongKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const headerB64 = base64urlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' }));
  const payloadB64 = base64urlEncode(
    JSON.stringify({
      sub: 'test-uid',
      aud: FIREBASE_PROJECT_ID,
      iss: FIREBASE_EXPECTED_ISSUER,
      exp: nowSec + 3600,
      iat: nowSec - 5,
      email: 'user@fahamni.test',
      email_verified: true,
    })
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), wrongKey);
  const sigB64 = Buffer.from(signature)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const badToken = `${signingInput}.${sigB64}`;

  await assert.rejects(() => verifyFirebaseIdToken(badToken), /Invalid ID token/);
}

async function testWrongAudience() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec, { aud: 'wrong-project' });
  await assert.rejects(() => verifyFirebaseIdToken(token), /Invalid ID token/);
}

async function testWrongIssuer() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec, { iss: 'https://securetoken.google.com/wrong-project' });
  await assert.rejects(() => verifyFirebaseIdToken(token), /Invalid ID token/);
}

async function testMissingSubject() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const headerB64 = base64urlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' }));
  const payloadB64 = base64urlEncode(
    JSON.stringify({
      aud: FIREBASE_PROJECT_ID,
      iss: FIREBASE_EXPECTED_ISSUER,
      exp: nowSec + 3600,
      iat: nowSec - 5,
      email: 'user@fahamni.test',
      email_verified: true,
      // no `sub`
    })
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), testPrivateKey);
  const sigB64 = Buffer.from(signature)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const token = `${signingInput}.${sigB64}`;

  await assert.rejects(() => verifyFirebaseIdToken(token), /Invalid ID token/);
}

async function testExpiredToken() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec - 7200, { exp: nowSec - 3600 }); // expired 1 hour ago
  await assert.rejects(() => verifyFirebaseIdToken(token), /Invalid ID token/);
}

async function testFutureIssuedToken() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec, { iat: nowSec + 3600 }); // issued 1 hour in the future
  await assert.rejects(() => verifyFirebaseIdToken(token), /Invalid ID token/);
}

async function testUnknownKeyId() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'different-kid': testPublicKeyPem }); // kid doesn't match token's kid
  fetchShouldFail = false;

  const token = makeValidToken(nowSec);
  await assert.rejects(() => verifyFirebaseIdToken(token), /Invalid ID token/);
}

async function testUnverifiedEmail() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec, { email_verified: false });
  await assert.rejects(() => verifyFirebaseIdToken(token), /Invalid ID token/);
}

async function testKeyServiceOutage() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  // Prime the cache first with a successful call
  await verifyFirebaseIdToken(makeValidToken(nowSec));
  // Now simulate outage
  fetchShouldFail = true;

  // Should still work with cached key
  const token = makeValidToken(nowSec);
  const decoded = await verifyFirebaseIdToken(token);
  assert.strictEqual(decoded.sub.length > 0, true);
}

async function testMalformedToken() {
  setMockKeys({});
  fetchShouldFail = false;

  await assert.rejects(() => verifyFirebaseIdToken('not-a-jwt'), /Invalid ID token/);
  await assert.rejects(() => verifyFirebaseIdToken('a.b'), /Invalid ID token/);
  await assert.rejects(() => verifyFirebaseIdToken(''), /Invalid ID token/);
}

async function testAuthenticateRequestWithDbActiveAccount() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec);

  const mockDb = new MockD1Database();
  mockDb.setProfileResult({
    uid: (() => {
      // Extract sub from token payload (approximate)
      const payloadPart = token.split('.')[1];
      const payloadJson = Buffer.from(payloadPart, 'base64').toString();
      const payload = JSON.parse(payloadJson);
      return payload.sub as string;
    })(),
    is_active: 1,
    tokens_revoked_at: null,
  } as MockProfile);

  const env = { DB: mockDb } as any;
  const request = new Request('https://example.com/api/me', {
    headers: { authorization: `Bearer ${token}` },
  });

  const decoded = await authenticateRequestWithDb(request, env);
  assert.strictEqual(typeof decoded.uid, 'string');
  assert.ok(decoded.uid.length > 0);
}

async function testAuthenticateRequestWithDbDeactivatedAccount() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec);

  const mockDb = new MockD1Database();
  const payloadPart = token.split('.')[1];
  const payload = JSON.parse(Buffer.from(payloadPart, 'base64').toString());
  mockDb.setProfileResult({
    uid: payload.sub as string,
    is_active: 0, // deactivated
    tokens_revoked_at: null,
  } as MockProfile);

  const env = { DB: mockDb } as any;
  const request = new Request('https://example.com/api/me', {
    headers: { authorization: `Bearer ${token}` },
  });

  await assert.rejects(() => authenticateRequestWithDb(request, env), /Authentication failed/);
}

async function testAuthenticateRequestWithDbRevokedSession() {
  const nowSec = Math.floor(Date.now() / 1000);
  setMockKeys({ 'test-kid-1': testPublicKeyPem });
  fetchShouldFail = false;

  const token = makeValidToken(nowSec - 100); // token issued 100s ago

  const mockDb = new MockD1Database();
  const payloadPart = token.split('.')[1];
  const payload = JSON.parse(Buffer.from(payloadPart, 'base64').toString());
  // Revoked after token was issued
  mockDb.setProfileResult({
    uid: payload.sub as string,
    is_active: 1,
    tokens_revoked_at: new Date(nowSec * 1000 - 50).toISOString(), // revoked 50s ago
  } as MockProfile);

  const env = { DB: mockDb } as any;
  const request = new Request('https://example.com/api/me', {
    headers: { authorization: `Bearer ${token}` },
  });

  await assert.rejects(() => authenticateRequestWithDb(request, env), /Authentication failed/);
}

async function testAuthenticateRequestMissingAuthHeader() {
  const mockDb = new MockD1Database();
  const env = { DB: mockDb } as any;
  const request = new Request('https://example.com/api/me');

  await assert.rejects(() => authenticateRequestWithDb(request, env), /Authentication required/);
}

// ---------------------------------------------------------------------------
// Run all tests
// ---------------------------------------------------------------------------

setupRsaKeys();
installMockFetch();

await runTest('Valid Firebase ID token authenticates', testValidToken);
await runTest('Invalid signature is rejected', testInvalidSignature);
await runTest('Wrong audience is rejected', testWrongAudience);
await runTest('Wrong issuer is rejected', testWrongIssuer);
await runTest('Missing subject (sub) is rejected', testMissingSubject);
await runTest('Expired token is rejected', testExpiredToken);
await runTest('Future-issued token is rejected', testFutureIssuedToken);
await runTest('Unknown key ID is rejected', testUnknownKeyId);
await runTest('Unverified email is rejected', testUnverifiedEmail);
await runTest('Key service outage uses cached keys', testKeyServiceOutage);
await runTest('Malformed token is rejected', testMalformedToken);
await runTest('authenticateRequestWithDb active account', testAuthenticateRequestWithDbActiveAccount);
await runTest('authenticateRequestWithDb deactivated account', testAuthenticateRequestWithDbDeactivatedAccount);
await runTest('authenticateRequestWithDb revoked session', testAuthenticateRequestWithDbRevokedSession);
await runTest('authenticateRequestWithDb missing auth header', testAuthenticateRequestMissingAuthHeader);

uninstallMockFetch();

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

const passed = results.filter((r) => r.passed).length;
const failed = results.filter((r) => !r.passed).length;

console.log(`\nFirebase Auth Tests: ${passed} passed, ${failed} failed out of ${results.length}`);

if (failed > 0) {
  process.exit(1);
}
