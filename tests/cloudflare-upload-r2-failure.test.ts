import assert from 'node:assert/strict';
import crypto from 'crypto';
import { onRequestPost } from '../functions/api/admin/exams/[examId]/upload-pdf.ts';
import { clearFirebasePublicKeysCache } from '../functions/api/_shared.ts';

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

const FIREBASE_PROJECT_ID = 'fahamni-15909';
const FIREBASE_EXPECTED_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

const privateKey = crypto.createPrivateKey(TEST_PRIVATE_KEY_PEM);
let originalFetch: typeof fetch;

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
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), privateKey);
  return `${signingInput}.${base64urlEncode(signature)}`;
}

function makeAdminToken(nowSec: number): string {
  return signRs256Jwt(
    {
      sub: 'admin-1',
      aud: FIREBASE_PROJECT_ID,
      iss: FIREBASE_EXPECTED_ISSUER,
      exp: nowSec + 3600,
      iat: nowSec - 5,
      auth_time: nowSec - 10,
      email: 'admin@fahamni.test',
      email_verified: true,
    },
    nowSec
  );
}

function installMockFetch(): void {
  originalFetch = globalThis.fetch;
  const mockFetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.includes('googleapis.com/robot/v1/metadata/x509')) {
      return new Response(JSON.stringify({ 'test-kid-1': TEST_CERT_PEM }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return originalFetch(input as any);
  };
  (globalThis as { fetch?: typeof fetch }).fetch = mockFetch;
}

function uninstallMockFetch(): void {
  globalThis.fetch = originalFetch;
}

interface RoutingD1 {
  prepare(sql: string): any;
  batch(): Promise<any[]>;
  exec(): Promise<any>;
  executedSqls: string[];
}

function createRoutingD1(
  routes: Array<{ match: string; rows: any[] }>,
  options: { failDocumentsInsert?: boolean } = {}
): RoutingD1 {
  const executedSqls: string[] = [];
  return {
    executedSqls,
    prepare(sql: string) {
      executedSqls.push(sql);
      const lower = sql.toLowerCase();
      const isDocumentsInsert =
        options.failDocumentsInsert === true &&
        lower.includes('insert into') &&
        lower.includes('documents');
      const route = routes.find((r) => lower.includes(r.match));
      const rows = route ? route.rows : [];
      const fail = () => {
        throw new Error('simulated documents insert failure');
      };
      const stmt: any = {
        bind: (..._values: unknown[]) => stmt,
        run: isDocumentsInsert ? fail : async () => ({ success: true, meta: { changes: 1 } }),
        all: isDocumentsInsert ? fail : async () => ({ results: rows }),
        first: isDocumentsInsert ? fail : async () => rows[0] ?? null,
        raw: isDocumentsInsert ? fail : async () => rows,
      };
      return stmt;
    },
    batch: async () => [],
    exec: async () => ({ success: true }),
  };
}

class R2Bucket {
  putCalls = 0;
  failPut = false;
  objects = new Map<string, { data: Buffer }>();

  async put(key: string, data: unknown): Promise<void> {
    this.putCalls++;
    if (this.failPut) throw new Error('simulated R2 put failure');
    this.objects.set(key, { data: Buffer.from(data as Uint8Array) });
  }
  async get(key: string): Promise<any> {
    const obj = this.objects.get(key);
    if (!obj) return null;
    return {
      arrayBuffer: async () => obj.data.buffer.slice(obj.data.byteOffset, obj.data.byteOffset + obj.data.byteLength),
      size: obj.data.length,
    };
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
  async list(): Promise<any> {
    return { objects: Array.from(this.objects.keys()).map((key) => ({ key })), truncated: false, cursor: undefined };
  }
}

const pdfBase64 = Buffer.from('%PDF-1.4 test content').toString('base64');

let lastToken: string;

function makeContext(db: RoutingD1, bucket: R2Bucket, examId = '7') {
  const request = new Request('https://example.com/api/admin/exams/7/upload-pdf', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${lastToken}` },
    body: JSON.stringify({
      fileBase64: pdfBase64,
      originalFilename: 'exam.pdf',
      target: 'ORIGINAL_EXAM',
      visibility: 'PUBLIC',
    }),
  });
  return {
    request,
    params: { examId },
    env: { DB: db as any, DOCUMENTS: bucket as any },
    data: {},
    waitUntil: async (_p: Promise<unknown>) => {},
    next: async () => undefined,
  } as any;
}

const ISO = new Date().toISOString();
const profileRow = ['admin-1', 'admin@fahamni.test', 'Admin', '', null, 'ADMIN', 'ar', 1, null, ISO, ISO];
const examRow = [
  7, 'test-exam', 'Test Exam', '', 'BAC', 2024, 'Session Normale',
  null, null, null, null, null, null, '', '', 5, 210, 7.5, 'Élevée', '[]',
  'ONEC Algérie — Ministère de l’Éducation Nationale', 'VERIFIED', 'PUBLISHED',
  null, 0, 0, '{}', ISO, ISO,
];

async function runCase(
  name: string,
  build: () => { db: RoutingD1; bucket: R2Bucket },
  assertFn: (ctx: { db: RoutingD1; bucket: R2Bucket; response: Response; body: any }) => Promise<void>
): Promise<void> {
  try {
    const { db, bucket } = build();
    const response = await onRequestPost(makeContext(db, bucket));
    const body = await response.json().catch(() => null);
    await assertFn({ db, bucket, response, body });
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}\n  ${err instanceof Error ? err.message : err}`);
  }
}

let passed = 0;
let failed = 0;

async function main() {
  installMockFetch();
  clearFirebasePublicKeysCache();
  lastToken = makeAdminToken(Math.floor(Date.now() / 1000));

  try {
    await runCase(
      'upload-pdf: R2 put failure returns 500 and writes no documents/exam metadata',
      () => {
        const routes: Array<{ match: string; rows: any[] }> = [
          { match: 'profiles', rows: [profileRow] },
          { match: 'exams', rows: [examRow] },
          { match: 'documents', rows: [] },
        ];
        const db = createRoutingD1(routes);
        const bucket = new R2Bucket();
        bucket.failPut = true;
        return { db, bucket };
      },
      async ({ db, bucket, response, body }) => {
        assert.equal(response.status, 500);
        assert.equal(body.code, 'STORAGE_UPLOAD_FAILED');
        assert.equal(bucket.putCalls, 1);
        assert.equal(bucket.objects.size, 0);

        const normalized = db.executedSqls.map((s) => s.toLowerCase());
        assert.ok(
          !normalized.some((s) => s.includes('insert into') && s.includes('documents')),
          'no documents row inserted before R2 storage succeeded'
        );
        assert.ok(
          !normalized.some((s) => /^\s*update\b/.test(s) && s.includes('exams')),
          'no exam update issued when R2 storage failed'
        );
        assert.ok(
          db.executedSqls.some((s) => s.toLowerCase().includes('from "exams"')),
          'exam lookup ran before the R2 upload'
        );
      }
    );

    await runCase(
      'upload-pdf: documents insert failure cleans up the R2 object and writes no exam link',
      () => {
        const db = createRoutingD1(
          [
            { match: 'profiles', rows: [profileRow] },
            { match: 'exams', rows: [examRow] },
            { match: 'documents', rows: [] },
          ],
          { failDocumentsInsert: true }
        );
        const bucket = new R2Bucket();
        return { db, bucket };
      },
      async ({ db, bucket, response, body }) => {
        assert.equal(response.status, 500);
        assert.equal(body.code, 'DB_INSERT_FAILED');
        assert.equal(bucket.objects.size, 0, 'R2 object deleted after metadata insert failure');
        assert.ok(
          !db.executedSqls.some((s) => /^\s*update\b/i.test(s) && s.toLowerCase().includes('exams')),
          'no exam update issued when metadata persistence failed'
        );
      }
    );
  } finally {
    uninstallMockFetch();
    clearFirebasePublicKeysCache();
  }

  console.log(`\nCloudflare upload-pdf R2 failure tests: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exitCode = 1;
});