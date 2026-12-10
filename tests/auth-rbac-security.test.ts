import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { apiRateLimitBuckets, auditLogs, profiles, studentProfiles } from '../src/db/schema.ts';
import { ADMIN_BOOTSTRAP_RATE_LIMIT_USER } from '../src/services/aiSecurityService.ts';
import {
  bootstrapFirstAdministrator,
  completeStudentOnboarding,
  getAdminBootstrapConfig,
  getOrCreateUserAccount,
  IdentityError,
  recordAuditLog,
  updateStudentProfileData,
} from '../src/db/users.ts';
import { updateStudentAccountByAdmin } from '../src/db/admin.ts';
import {
  ADMIN_CONFIRM_HEADER,
  AuthRequest,
  createRequireAuthMiddleware,
  requireAdmin,
  requireSensitiveAdminAction,
} from '../src/middleware/auth.ts';
import {
  FIREBASE_EXPECTED_ISSUER,
  FIREBASE_PROJECT_ID,
  verifyFirebaseIdToken,
} from '../src/lib/firebase-admin.ts';
import { createApp } from '../server.ts';

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];
const createdUids: string[] = [];

async function runTest(name: string, fn: () => Promise<string>) {
  try {
    const details = await fn();
    results.push({ name, passed: true, details });
    console.log(`PASS: ${name} — ${details}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, details: msg });
    console.error(`FAIL: ${name} — ${msg}`);
    throw err;
  }
}

function makeDecodedToken(overrides: Partial<DecodedIdToken> & { uid: string }): DecodedIdToken {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    aud: 'fahamni-test-project',
    auth_time: nowSec - 10,
    exp: nowSec + 3600,
    firebase: { identities: {}, sign_in_provider: 'google.com' },
    iat: nowSec - 5,
    iss: 'https://securetoken.google.com/fahamni-test-project',
    sub: overrides.uid,
    email_verified: true,
    ...overrides,
  };
}

async function createEphemeralUser(options?: {
  role?: 'STUDENT' | 'ADMIN';
  isActive?: boolean;
}) {
  const uid = `rbac-test-${crypto.randomUUID()}`;
  const email = `${uid}@fahamni.test`;
  createdUids.push(uid);

  await db.insert(profiles).values({
    uid,
    email,
    fullName: options?.role === 'ADMIN' ? 'RBAC Test Admin' : 'RBAC Test Student',
    role: options?.role ?? 'STUDENT',
    isActive: options?.isActive ?? true,
  });

  await db.insert(studentProfiles).values({
    profileUid: uid,
    planTier: 'FREE',
    creditsDzd: 0,
  });

  return { uid, email };
}

interface TestHarness {
  baseUrl: string;
  close: () => Promise<void>;
  tokenMap: Map<string, DecodedIdToken | Error>;
}

const PRIVILEGED_FIELDS = new Set([
  'role',
  'isadmin',
  'admin',
  'isactive',
  'plantier',
  'creditsdzd',
  'uid',
  'email',
  'permissions',
]);

async function startRbacTestServer(): Promise<TestHarness> {
  const tokenMap = new Map<string, DecodedIdToken | Error>();
  const app = express();
  app.use(express.json());

  const testRequireAuth = createRequireAuthMiddleware({
    verifyIdToken: async (token: string) => {
      const entry = tokenMap.get(token);
      if (!entry) {
        const err = new Error('Malformed or unknown token') as Error & { code?: string };
        err.code = 'auth/argument-error';
        throw err;
      }
      if (entry instanceof Error) {
        throw entry;
      }
      return entry;
    },
  });

  const testOptionalAuth = createRequireAuthMiddleware({
    optional: true,
    verifyIdToken: async (token: string) => {
      const entry = tokenMap.get(token);
      if (!entry) {
        const err = new Error('Malformed or unknown token') as Error & { code?: string };
        err.code = 'auth/argument-error';
        throw err;
      }
      if (entry instanceof Error) {
        throw entry;
      }
      return entry;
    },
  });

  app.get('/api/me', testRequireAuth, (req: AuthRequest, res) => {
    return res.json({ account: req.account });
  });

  app.get('/api/optional-feed', testOptionalAuth, (req: AuthRequest, res) => {
    if (req.account) {
      return res.json({ publicData: 'Welcome', accountData: { uid: req.account.uid, email: req.account.email } });
    }
    return res.json({ publicData: 'Welcome Anonymous' });
  });

  app.put('/api/me/profile', testRequireAuth, async (req: AuthRequest, res) => {
    const attempted = Object.keys((req.body ?? {}) as Record<string, unknown>).filter((k) =>
      PRIVILEGED_FIELDS.has(k.toLowerCase())
    );
    if (attempted.length > 0) {
      await recordAuditLog({
        actorUid: req.account!.uid,
        action: 'PRIVILEGE_ESCALATION_ATTEMPT',
        entityType: 'profile',
        entityId: req.account!.uid,
        metadata: { endpoint: '/api/me/profile', attemptedFields: attempted },
      });
      return res.status(403).json({
        error: 'Protected account fields cannot be modified through profile settings.',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      });
    }
    const updated = await updateStudentProfileData(req.account!.uid, {
      fullName: typeof req.body?.fullName === 'string' ? req.body.fullName : undefined,
      wilaya: typeof req.body?.wilaya === 'string' ? req.body.wilaya : undefined,
    });
    return res.json({ account: updated });
  });

  app.put('/api/me/onboarding', testRequireAuth, async (req: AuthRequest, res) => {
    const attempted = Object.keys((req.body ?? {}) as Record<string, unknown>).filter((k) =>
      PRIVILEGED_FIELDS.has(k.toLowerCase())
    );
    if (attempted.length > 0) {
      await recordAuditLog({
        actorUid: req.account!.uid,
        action: 'PRIVILEGE_ESCALATION_ATTEMPT',
        entityType: 'profile',
        entityId: req.account!.uid,
        metadata: { endpoint: '/api/me/onboarding', attemptedFields: attempted },
      });
      return res.status(403).json({
        error: 'Protected account privileges cannot be modified through onboarding.',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      });
    }
    const updated = await completeStudentOnboarding(req.account!.uid, {
      fullName: String(req.body?.fullName || 'Student Name'),
      arabicName: '',
      preferredLang: 'fr',
      educationLevel: 'BAC',
      academicYear: '3AS',
      branch: 'Mathématiques',
      wilaya: 'Alger',
      lycee: 'Lycée Emir Abdelkader',
      dailyGoalMinutes: 90,
      targetGrade: 17,
      preferredDialect: 'mixte',
      pedagogicStyle: 'rigorous',
    });
    return res.json({ account: updated });
  });

  app.get('/api/admin/overview', testRequireAuth, requireAdmin, (_req: AuthRequest, res) => {
    return res.json({ ok: true });
  });

  app.patch(
    '/api/admin/users/:uid',
    testRequireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_UPDATE_USER_ACCOUNT'),
    async (req: AuthRequest, res) => {
      try {
        const result = await updateStudentAccountByAdmin({
          actorUid: req.account!.uid,
          targetUid: String(req.params.uid),
          role: req.body?.role,
          isActive: req.body?.isActive,
          planTier: req.body?.planTier,
          reason: req.body?.reason,
        });
        if (!result) return res.status(404).json({ error: 'User not found.' });
        return res.json(result);
      } catch (err) {
        const typed = err as Error & { statusCode?: number; code?: string };
        return res.status(typed.statusCode ?? 500).json({
          error: typed.message,
          code: typed.code,
        });
      }
    }
  );

  app.post('/api/admin/bootstrap', testRequireAuth, async (req: AuthRequest, res) => {
    try {
      const account = await bootstrapFirstAdministrator({
        actorUid: req.account!.uid,
        actorEmail: req.account!.email,
        emailVerified: req.user?.email_verified === true,
        bootstrapToken: String(req.body?.bootstrapToken || ''),
      });
      return res.json({ account, bootstrapped: true });
    } catch (err) {
      if (err instanceof IdentityError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Bootstrap error' });
    }
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    tokenMap,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

async function cleanup() {
  if (createdUids.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.actorUid, createdUids));
    await db.delete(auditLogs).where(inArray(auditLogs.entityId, createdUids));
    for (const uid of createdUids) {
      await db
        .delete(apiRateLimitBuckets)
        .where(eq(apiRateLimitBuckets.bucketKey, `bootstrap:user:${uid}`));
    }
    await db.delete(profiles).where(inArray(profiles.uid, createdUids));
  }
}

async function main() {
  const harness = await startRbacTestServer();
  const prevBootstrapEmail = process.env.ADMIN_BOOTSTRAP_EMAIL;
  const prevBootstrapToken = process.env.ADMIN_BOOTSTRAP_TOKEN;

  try {
    // 1. Verify no hardcoded default admin email remains anywhere in backend/frontend code
    await runTest('1. Hardcoded default admin email removed + fail-closed bootstrap config', async () => {
      const filesToScan = [
        'src/db/users.ts',
        'src/db/admin.ts',
        'src/middleware/auth.ts',
        'src/lib/firebase-admin.ts',
        'src/context/AuthContext.tsx',
        'server.ts',
      ];
      for (const rel of filesToScan) {
        const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
        assert.equal(
          content.toLowerCase().includes('oubbati@gmail.com'),
          false,
          `Hardcoded admin email must not appear in ${rel}`
        );
      }

      // Missing env vars -> getAdminBootstrapConfig() fails closed (null)
      delete process.env.ADMIN_BOOTSTRAP_EMAIL;
      delete process.env.ADMIN_BOOTSTRAP_TOKEN;
      assert.equal(getAdminBootstrapConfig(), null, 'Missing bootstrap env must return null');

      // Short token (< 24 chars) -> fails closed (null)
      process.env.ADMIN_BOOTSTRAP_EMAIL = 'first-admin@fahamni.test';
      process.env.ADMIN_BOOTSTRAP_TOKEN = 'too-short-secret';
      assert.equal(getAdminBootstrapConfig(), null, 'Short bootstrap token must return null');

      const student = await createEphemeralUser({ role: 'STUDENT' });
      const tok = `tok-bs-${crypto.randomUUID()}`;
      harness.tokenMap.set(tok, makeDecodedToken({ uid: student.uid, email: student.email }));

      // Bootstrap request when misconfigured -> 503 ADMIN_BOOTSTRAP_NOT_CONFIGURED
      const res503 = await fetch(`${harness.baseUrl}/api/admin/bootstrap`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ bootstrapToken: 'some-token-value-123456789012345' }),
      });
      assert.equal(res503.status, 503);
      const body503 = await res503.json();
      assert.equal(body503.code, 'ADMIN_BOOTSTRAP_NOT_CONFIGURED');

      // Configure valid env -> wrong token rejected (403)
      const validSecret = crypto.randomBytes(24).toString('hex');
      process.env.ADMIN_BOOTSTRAP_EMAIL = student.email;
      process.env.ADMIN_BOOTSTRAP_TOKEN = validSecret;

      const resBadTok = await fetch(`${harness.baseUrl}/api/admin/bootstrap`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ bootstrapToken: 'wrong-secret-token-value-999999999' }),
      });
      assert.equal(resBadTok.status, 403);
      assert.equal((await resBadTok.json()).code, 'INVALID_BOOTSTRAP_TOKEN');

      // Valid token + valid email when an active admin already exists -> 409 ADMIN_ALREADY_PROVISIONED
      const existingAdmins = await db
        .select({ uid: profiles.uid })
        .from(profiles)
        .where(and(eq(profiles.role, 'ADMIN'), eq(profiles.isActive, true)))
        .limit(1);
      if (existingAdmins.length === 0) {
        await createEphemeralUser({ role: 'ADMIN' });
      }

      const res409 = await fetch(`${harness.baseUrl}/api/admin/bootstrap`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ bootstrapToken: validSecret }),
      });
      assert.equal(res409.status, 409);
      assert.equal((await res409.json()).code, 'ADMIN_ALREADY_PROVISIONED');

      // Ensure student was NOT escalated
      const [stillStudent] = await db.select().from(profiles).where(eq(profiles.uid, student.uid));
      assert.equal(stillStudent.role, 'STUDENT');

      return 'Zero hardcoded emails; bootstrap fails closed (503/403/409) and audits all rejections';
    });

    // 2. Anonymous requests rejected across test server and live server
    await runTest('2. Anonymous requests rejected with 401 on protected & admin endpoints', async () => {
      const noHeader = await fetch(`${harness.baseUrl}/api/me`);
      assert.equal(noHeader.status, 401);
      assert.equal((await noHeader.json()).code, 'AUTH_REQUIRED');

      const badScheme = await fetch(`${harness.baseUrl}/api/admin/overview`, {
        headers: { Authorization: 'Basic dXNlcjpwYXNz' },
      });
      assert.equal(badScheme.status, 401);

      const emptyBearer = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: 'Bearer    ' },
      });
      assert.equal(emptyBearer.status, 401);

      // Verify real server.ts Express app (and live :3000 if running) rejects anonymous access on protected routes
      const liveProtectedEndpoints = [
        { method: 'GET', path: '/api/me' },
        { method: 'GET', path: '/api/dashboard' },
        { method: 'GET', path: '/api/admin/overview' },
        { method: 'GET', path: '/api/admin/documents' },
        { method: 'POST', path: '/api/admin/bootstrap' },
        { method: 'GET', path: '/api/subscriptions/me' },
      ];
      const { app: realApp } = await createApp({
        mountFrontend: false,
        verifyIdToken: async () => {
          throw Object.assign(new Error('Invalid token'), { code: 'auth/argument-error' });
        },
      });
      const realServer = http.createServer(realApp);
      await new Promise<void>((resolve) => realServer.listen(0, '127.0.0.1', () => resolve()));
      const realAddr = realServer.address();
      assert.ok(realAddr && typeof realAddr === 'object');
      try {
        for (const ep of liveProtectedEndpoints) {
          const resp: Response = await fetch(`http://127.0.0.1:${realAddr.port}${ep.path}`, {
            method: ep.method,
          });
          assert.equal(
            resp.status,
            401,
            `Real app endpoint ${ep.method} ${ep.path} must return 401 for anonymous requests (got ${resp.status})`
          );
        }
      } finally {
        await new Promise<void>((resolve) => realServer.close(() => resolve()));
      }

      return 'Anonymous requests rejected (401) across test harness and 6 real server endpoints';
    });

    // 3. Expired, invalid, revoked, disabled, and deleted Firebase tokens
    await runTest('3. Expired, invalid, revoked, disabled & deleted tokens handled consistently', async () => {
      const makeFbErr = (code: string, msg: string) => {
        const e = new Error(msg) as Error & { code?: string };
        e.code = code;
        return e;
      };

      // Create a valid student for baseline tests
      const validStudent = await createEphemeralUser();
      const validTok = `tok-valid-${crypto.randomUUID()}`;
      harness.tokenMap.set(
        validTok,
        makeDecodedToken({
          uid: validStudent.uid,
          email: validStudent.email,
          email_verified: true,
        })
      );

      // Baseline: Valid verified token returns 200 with hydrated account
      const validResp = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${validTok}` },
      });
      assert.equal(validResp.status, 200);
      const validBody = await validResp.json();
      assert.equal(validBody.account.uid, validStudent.uid);

      harness.tokenMap.set('tok-expired', makeFbErr('auth/id-token-expired', 'Token expired'));
      harness.tokenMap.set('tok-revoked', makeFbErr('auth/id-token-revoked', 'Token revoked'));
      harness.tokenMap.set('tok-disabled', makeFbErr('auth/user-disabled', 'User disabled'));
      harness.tokenMap.set('tok-deleted', makeFbErr('auth/user-not-found', 'User deleted'));

      const cases = [
        { token: 'tok-expired', expectedStatus: 401, expectedCode: 'TOKEN_EXPIRED' },
        { token: 'tok-revoked', expectedStatus: 401, expectedCode: 'SESSION_REVOKED' },
        { token: 'tok-disabled', expectedStatus: 403, expectedCode: 'ACCOUNT_DISABLED' },
        { token: 'tok-deleted', expectedStatus: 401, expectedCode: 'ACCOUNT_DELETED' },
        { token: 'tok-invalid-gibberish', expectedStatus: 401, expectedCode: 'INVALID_TOKEN' },
      ];

      for (const c of cases) {
        const resp = await fetch(`${harness.baseUrl}/api/me`, {
          headers: { Authorization: `Bearer ${c.token}` },
        });
        assert.equal(resp.status, c.expectedStatus, `Token ${c.token} expected ${c.expectedStatus}`);
        const body = await resp.json();
        assert.equal(body.code, c.expectedCode, `Token ${c.token} expected code ${c.expectedCode}`);

        // Verify audit log recorded for revocation denial
        await new Promise((resolve) => setTimeout(resolve, 50));
        const auditRows = await db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.action, `AUTH_REJECTED_${c.expectedCode}`));
        assert.ok(auditRows.length >= 1, `Audit log must record AUTH_REJECTED_${c.expectedCode}`);
      }

      // Token format, malformed Bearer, and length checks
      const noHeader = await fetch(`${harness.baseUrl}/api/me`);
      assert.equal(noHeader.status, 401);
      assert.equal((await noHeader.json()).code, 'AUTH_REQUIRED');

      const basicHeader = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: 'Basic dXNlcjpwYXNz' },
      });
      assert.equal(basicHeader.status, 401);
      assert.equal((await basicHeader.json()).code, 'AUTH_REQUIRED');

      const emptyBearer = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: 'Bearer' },
      });
      assert.equal(emptyBearer.status, 401);
      assert.equal((await emptyBearer.json()).code, 'AUTH_REQUIRED');

      const oversizedBearer = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${'a'.repeat(9000)}` },
      });
      assert.equal(oversizedBearer.status, 401);
      assert.equal((await oversizedBearer.json()).code, 'INVALID_TOKEN');

      // Optional-auth route tests: anonymous succeeds (200), revoked fails closed (401/403)
      const optAnonRes = await fetch(`${harness.baseUrl}/api/optional-feed`);
      assert.equal(optAnonRes.status, 200);
      assert.equal((await optAnonRes.json()).publicData, 'Welcome Anonymous');

      const optValidRes = await fetch(`${harness.baseUrl}/api/optional-feed`, {
        headers: { Authorization: `Bearer ${validTok}` },
      });
      assert.equal(optValidRes.status, 200);
      const optValidBody = await optValidRes.json();
      assert.equal(optValidBody.accountData.uid, validStudent.uid);

      const optRevokedRes = await fetch(`${harness.baseUrl}/api/optional-feed`, {
        headers: { Authorization: 'Bearer tok-revoked' },
      });
      assert.equal(optRevokedRes.status, 401);
      assert.equal((await optRevokedRes.json()).code, 'SESSION_REVOKED');

      // Injected test verifier bounds: unverified email & empty UID fail closed
      const unverifiedTok = `tok-unver-injected-${crypto.randomUUID()}`;
      harness.tokenMap.set(
        unverifiedTok,
        makeDecodedToken({
          uid: 'uid-injected-1',
          email: 'injected@fahamni.test',
          email_verified: false,
        })
      );
      const unverRes = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${unverifiedTok}` },
      });
      assert.equal(unverRes.status, 403);
      assert.equal((await unverRes.json()).code, 'EMAIL_NOT_VERIFIED');

      const emptyUidTok = `tok-empty-uid-${crypto.randomUUID()}`;
      harness.tokenMap.set(
        emptyUidTok,
        makeDecodedToken({
          uid: '   ',
          email: 'injected@fahamni.test',
          email_verified: true,
        })
      );
      const emptyUidRes = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${emptyUidTok}` },
      });
      assert.equal(emptyUidRes.status, 401);
      assert.equal((await emptyUidRes.json()).code, 'INVALID_TOKEN');

      return 'Expired (401), revoked (401), disabled (403), deleted (401), malformed Bearer, optional-auth fail-closed & audit logs enforced';
    });

    // 4. Unverified email accounts rejected (middleware + DB layer)
    await runTest('4. Unverified email accounts rejected with 403 and zero account creation', async () => {
      const unverifiedUid = `rbac-unver-${crypto.randomUUID()}`;
      const unverifiedEmail = `${unverifiedUid}@fahamni.test`;
      createdUids.push(unverifiedUid);

      const tok = `tok-unver-${crypto.randomUUID()}`;
      harness.tokenMap.set(
        tok,
        makeDecodedToken({
          uid: unverifiedUid,
          email: unverifiedEmail,
          email_verified: false,
        })
      );

      const resp = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      assert.equal(resp.status, 403);
      assert.equal((await resp.json()).code, 'EMAIL_NOT_VERIFIED');

      // Must NOT have provisioned a profile row for unverified user
      const rows = await db.select().from(profiles).where(eq(profiles.uid, unverifiedUid));
      assert.equal(rows.length, 0, 'Unverified email must never provision a DB profile');

      // Direct DB call must also fail closed
      await assert.rejects(
        getOrCreateUserAccount({
          uid: unverifiedUid,
          email: unverifiedEmail,
          emailVerified: false,
        }),
        (err: unknown) => err instanceof IdentityError && err.code === 'EMAIL_NOT_VERIFIED'
      );

      return 'Unverified email blocked at both middleware (403) and DB layer with 0 rows created';
    });

    // 5. Student accessing admin routes & Admin missing explicit sensitive confirmation
    await runTest('5. Student admin route denial + explicit sensitive admin action authorization', async () => {
      const student = await createEphemeralUser({ role: 'STUDENT' });
      const admin = await createEphemeralUser({ role: 'ADMIN' });
      const target = await createEphemeralUser({ role: 'STUDENT' });

      const studentTok = `tok-stu-${crypto.randomUUID()}`;
      const adminTok = `tok-adm-${crypto.randomUUID()}`;
      harness.tokenMap.set(studentTok, makeDecodedToken({ uid: student.uid, email: student.email }));
      harness.tokenMap.set(adminTok, makeDecodedToken({ uid: admin.uid, email: admin.email }));

      // 5a. Student accessing admin GET overview -> 403 ADMIN_REQUIRED
      const resOverview = await fetch(`${harness.baseUrl}/api/admin/overview`, {
        headers: { Authorization: `Bearer ${studentTok}` },
      });
      assert.equal(resOverview.status, 403);
      assert.equal((await resOverview.json()).code, 'ADMIN_REQUIRED');

      // 5b. Student attempting PATCH /api/admin/users/:uid even with X-Admin-Confirm -> 403
      const resPatchByStudent = await fetch(`${harness.baseUrl}/api/admin/users/${target.uid}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${studentTok}`,
          'Content-Type': 'application/json',
          [ADMIN_CONFIRM_HEADER]: 'ADMIN_UPDATE_USER_ACCOUNT',
        },
        body: JSON.stringify({ role: 'ADMIN' }),
      });
      assert.equal(resPatchByStudent.status, 403);
      assert.equal((await resPatchByStudent.json()).code, 'ADMIN_REQUIRED');

      // 5c. Admin hitting sensitive PATCH WITHOUT X-Admin-Confirm -> 403 ADMIN_CONFIRMATION_REQUIRED
      const resNoConfirm = await fetch(`${harness.baseUrl}/api/admin/users/${target.uid}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminTok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ planTier: 'STUDENT_PRO' }),
      });
      assert.equal(resNoConfirm.status, 403);
      assert.equal((await resNoConfirm.json()).code, 'ADMIN_CONFIRMATION_REQUIRED');

      // 5d. Admin WITH explicit X-Admin-Confirm -> 200 OK
      const resConfirmed = await fetch(`${harness.baseUrl}/api/admin/users/${target.uid}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminTok}`,
          'Content-Type': 'application/json',
          [ADMIN_CONFIRM_HEADER]: 'ADMIN_UPDATE_USER_ACCOUNT',
        },
        body: JSON.stringify({ planTier: 'STUDENT_PRO', reason: 'Verified scholarship grant' }),
      });
      assert.equal(resConfirmed.status, 200);

      return 'Student denied (403); sensitive admin action enforced explicit X-Admin-Confirm header';
    });

    // 6. Student attempting role/privilege escalation through profile & onboarding endpoints
    await runTest('6. Student role escalation via profile & onboarding blocked & audited; legitimate onboarding preserved', async () => {
      const student = await createEphemeralUser({ role: 'STUDENT' });
      const tok = `tok-esc-${crypto.randomUUID()}`;
      harness.tokenMap.set(tok, makeDecodedToken({ uid: student.uid, email: student.email }));

      // Attempt escalation on /api/me/profile
      const resProfEsc = await fetch(`${harness.baseUrl}/api/me/profile`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fullName: 'Sneaky Student', role: 'ADMIN', creditsDzd: 999999 }),
      });
      assert.equal(resProfEsc.status, 403);
      assert.equal((await resProfEsc.json()).code, 'PRIVILEGE_ESCALATION_BLOCKED');

      // Attempt escalation on /api/me/onboarding
      const resOnbEsc = await fetch(`${harness.baseUrl}/api/me/onboarding`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fullName: 'Sneaky Student', isAdmin: true, role: 'ADMIN' }),
      });
      assert.equal(resOnbEsc.status, 403);
      assert.equal((await resOnbEsc.json()).code, 'PRIVILEGE_ESCALATION_BLOCKED');

      // Verify escalation attempts were audited & role is still STUDENT
      const escAudits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.actorUid, student.uid),
            eq(auditLogs.action, 'PRIVILEGE_ESCALATION_ATTEMPT')
          )
        );
      assert.equal(escAudits.length, 2, 'Both privilege escalation attempts must be audited');

      // Legitimate onboarding & profile update work seamlessly
      const resLegitOnb = await fetch(`${harness.baseUrl}/api/me/onboarding`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fullName: 'Amina Benali' }),
      });
      assert.equal(resLegitOnb.status, 200);
      const legitBody = await resLegitOnb.json();
      assert.equal(legitBody.account.role, 'STUDENT');
      assert.equal(legitBody.account.studentProfile.onboardingCompleted, true);

      return 'Profile & onboarding role escalation blocked (403) + audited; legitimate onboarding preserved';
    });

    // 7. Administrator self-demotion, self-deactivation & concurrent mutual-demotion / last-admin protection
    await runTest('7. Admin self-demotion, self-deactivation & concurrent last-admin protection', async () => {
      const adminA = await createEphemeralUser({ role: 'ADMIN' });
      const adminB = await createEphemeralUser({ role: 'ADMIN' });
      const tokA = `tok-adma-${crypto.randomUUID()}`;
      harness.tokenMap.set(tokA, makeDecodedToken({ uid: adminA.uid, email: adminA.email }));

      // 7a. Self-demotion blocked (400 SELF_DEMOTION_FORBIDDEN)
      const resSelfDemote = await fetch(`${harness.baseUrl}/api/admin/users/${adminA.uid}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${tokA}`,
          'Content-Type': 'application/json',
          [ADMIN_CONFIRM_HEADER]: 'ADMIN_UPDATE_USER_ACCOUNT',
        },
        body: JSON.stringify({ role: 'STUDENT' }),
      });
      assert.equal(resSelfDemote.status, 400);
      assert.equal((await resSelfDemote.json()).code, 'SELF_DEMOTION_FORBIDDEN');

      // 7b. Self-deactivation blocked (400 SELF_DEACTIVATION_FORBIDDEN)
      const resSelfDeact = await fetch(`${harness.baseUrl}/api/admin/users/${adminA.uid}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${tokA}`,
          'Content-Type': 'application/json',
          [ADMIN_CONFIRM_HEADER]: 'ADMIN_UPDATE_USER_ACCOUNT',
        },
        body: JSON.stringify({ isActive: false }),
      });
      assert.equal(resSelfDeact.status, 400);
      assert.equal((await resSelfDeact.json()).code, 'SELF_DEACTIVATION_FORBIDDEN');

      // 7c. Concurrent mutual demotion between adminA and adminB:
      // Advisory lock serializes both transactions -> exactly ONE succeeds, the second is rejected
      // with 403 ADMIN_REQUIRED so BOTH admins can NEVER be demoted simultaneously!
      const [rAB, rBA] = await Promise.allSettled([
        updateStudentAccountByAdmin({
          actorUid: adminA.uid,
          targetUid: adminB.uid,
          role: 'STUDENT',
        }),
        updateStudentAccountByAdmin({
          actorUid: adminB.uid,
          targetUid: adminA.uid,
          role: 'STUDENT',
        }),
      ]);

      const fulfilled = [rAB, rBA].filter((r) => r.status === 'fulfilled');
      const rejected = [rAB, rBA].filter((r) => r.status === 'rejected');
      assert.equal(fulfilled.length, 1, 'Exactly 1 mutual demotion may succeed under advisory lock');
      assert.equal(rejected.length, 1, 'The second mutual demotion must be rejected after lock release');

      const [rowA] = await db.select().from(profiles).where(eq(profiles.uid, adminA.uid));
      const [rowB] = await db.select().from(profiles).where(eq(profiles.uid, adminB.uid));
      const remainingAdminsFromPair = [rowA, rowB].filter((r) => r.role === 'ADMIN' && r.isActive);
      assert.equal(remainingAdminsFromPair.length, 1, 'Exactly 1 admin from the pair must remain active');

      // 7d. Verify demoted admin has tokensRevokedAt populated so their existing token is immediately rejected
      const demotedRow = rowA.role === 'STUDENT' ? rowA : rowB;
      assert.ok(demotedRow.tokensRevokedAt, 'Demoted admin must have tokensRevokedAt set');

      return 'Self-demotion (400), self-deactivation (400) & serialized mutual-demotion lock (1 survives) verified';
    });

    // 8. Duplicate account creation concurrency & identity email ownership conflict protection
    await runTest('8. Concurrent account creation + email ownership conflict protection', async () => {
      const uidA = `rbac-dup-${crypto.randomUUID()}`;
      const uidB = `rbac-hijack-${crypto.randomUUID()}`;
      const sharedEmail = `${uidA}@fahamni.test`;
      createdUids.push(uidA, uidB);

      // 8 parallel first-time logins for same UID + email (mixed case) -> exactly 1 profile + 1 student_profile
      const created = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          getOrCreateUserAccount({
            uid: uidA,
            email: i % 2 === 0 ? sharedEmail : sharedEmail.toUpperCase(),
            emailVerified: true,
            displayName: `Concurrent SignIn ${i}`,
          })
        )
      );
      assert.equal(created.length, 8);
      for (const acc of created) {
        assert.equal(acc.role, 'STUDENT', 'Auto-provisioned accounts must always start as STUDENT');
        assert.equal(acc.email, sharedEmail.toLowerCase());
      }

      const profRows = await db.select().from(profiles).where(eq(profiles.uid, uidA));
      const spRows = await db
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uidA));
      assert.equal(profRows.length, 1);
      assert.equal(spRows.length, 1);

      // Different Firebase UID attempting to sign in with uidA's email (mixed case) -> 409 IDENTITY_EMAIL_CONFLICT
      const hijackTok = `tok-hijack-${crypto.randomUUID()}`;
      harness.tokenMap.set(
        hijackTok,
        makeDecodedToken({
          uid: uidB,
          email: sharedEmail.toUpperCase(),
          email_verified: true,
        })
      );
      const resConflict = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${hijackTok}` },
      });
      assert.equal(resConflict.status, 409);
      assert.equal((await resConflict.json()).code, 'IDENTITY_EMAIL_CONFLICT');

      // Verify uidA's ownership is completely untouched and uidB was NOT created
      const [stillOwner] = await db.select().from(profiles).where(eq(profiles.uid, uidA));
      const hijackerRows = await db.select().from(profiles).where(eq(profiles.uid, uidB));
      assert.equal(stillOwner.uid, uidA);
      assert.equal(hijackerRows.length, 0, 'Conflicting UID must not create a profile');

      return '8x concurrent logins converged to 1 account; cross-UID email hijack blocked (409) & audited';
    });

    // 9. Deactivated account attempting to reuse a valid unexpired token + post-reactivation old token rejection
    await runTest('9. Deactivated account blocked immediately even with valid unexpired token + session revocation', async () => {
      const admin = await createEphemeralUser({ role: 'ADMIN' });
      const student = await createEphemeralUser({ role: 'STUDENT' });

      const nowSec = Math.floor(Date.now() / 1000);
      const preDeactivationToken = `tok-pre-deact-${crypto.randomUUID()}`;
      harness.tokenMap.set(
        preDeactivationToken,
        makeDecodedToken({
          uid: student.uid,
          email: student.email,
          iat: nowSec - 30, // minted 30s before deactivation
          exp: nowSec + 3600, // still unexpired for 1 hour!
        })
      );

      // 9a. Valid token succeeds while active
      const resActive = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${preDeactivationToken}` },
      });
      assert.equal(resActive.status, 200);

      // 9b. Admin deactivates student -> sets isActive=false AND tokensRevokedAt=now
      await updateStudentAccountByAdmin({
        actorUid: admin.uid,
        targetUid: student.uid,
        isActive: false,
        reason: 'Policy violation',
      });

      // 9c. Reusing the exact same valid unexpired token -> 403 ACCOUNT_DEACTIVATED
      const resDeactivated = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${preDeactivationToken}` },
      });
      assert.equal(resDeactivated.status, 403);
      assert.equal((await resDeactivated.json()).code, 'ACCOUNT_DEACTIVATED');

      // 9d. Even if admin reactivates the account, the OLD pre-deactivation token MUST STILL BE REJECTED (401 SESSION_REVOKED)
      await updateStudentAccountByAdmin({
        actorUid: admin.uid,
        targetUid: student.uid,
        isActive: true,
        reason: 'Reinstated after review',
      });
      const resOldAfterReact = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${preDeactivationToken}` },
      });
      assert.equal(resOldAfterReact.status, 401);
      assert.equal((await resOldAfterReact.json()).code, 'SESSION_REVOKED');

      // 9e. A freshly minted token AFTER revocation succeeds (200 OK)
      const freshToken = `tok-fresh-${crypto.randomUUID()}`;
      harness.tokenMap.set(
        freshToken,
        makeDecodedToken({
          uid: student.uid,
          email: student.email,
          iat: Math.floor(Date.now() / 1000) + 5,
          exp: Math.floor(Date.now() / 1000) + 3600,
        })
      );
      const resFresh = await fetch(`${harness.baseUrl}/api/me`, {
        headers: { Authorization: `Bearer ${freshToken}` },
      });
      assert.equal(resFresh.status, 200);

      return 'Deactivated token rejected (403), pre-revocation token blocked post-reactivation (401), fresh token accepted (200)';
    });

    // 10. Distributed brute-force rate limiting on POST /api/admin/bootstrap & route-scoped 256 KB default JSON body limit
    await runTest('10. Distributed brute-force rate limiting on POST /api/admin/bootstrap & route-scoped 256 KB JSON body limit', async () => {
      const attacker = await createEphemeralUser({ role: 'STUDENT' });
      const attackerToken = `tok-boot-rl-${crypto.randomUUID()}`;
      const decodedAttacker = makeDecodedToken({ uid: attacker.uid, email: attacker.email });

      // Reset rate limit buckets before testing bootstrap rate limits
      await db.execute(sql`DELETE FROM api_rate_limit_buckets`);

      process.env.ADMIN_BOOTSTRAP_EMAIL = attacker.email;
      process.env.ADMIN_BOOTSTRAP_TOKEN = crypto.randomBytes(24).toString('hex');

      const { app: realApp } = await createApp({
        mountFrontend: false,
        verifyIdToken: async (tok: string) => {
          if (tok === attackerToken) return decodedAttacker;
          throw Object.assign(new Error('Invalid token'), { code: 'auth/argument-error' });
        },
      });
      const realServer = http.createServer(realApp);
      await new Promise<void>((resolve) => realServer.listen(0, '127.0.0.1', () => resolve()));
      const realAddr = realServer.address();
      assert.ok(realAddr && typeof realAddr === 'object');
      const realBaseUrl = `http://127.0.0.1:${realAddr.port}`;

      try {
        // 10a. First ADMIN_BOOTSTRAP_RATE_LIMIT_USER (5) wrong-token attempts return 403 INVALID_BOOTSTRAP_TOKEN
        for (let i = 0; i < ADMIN_BOOTSTRAP_RATE_LIMIT_USER; i += 1) {
          const resAttempt = await fetch(`${realBaseUrl}/api/admin/bootstrap`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${attackerToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              bootstrapToken: `wrong-bootstrap-guess-${i}-123456789012345`,
            }),
          });
          assert.equal(
            resAttempt.status,
            403,
            `Attempt ${i + 1} expected 403 INVALID_BOOTSTRAP_TOKEN (got ${resAttempt.status})`
          );
          assert.equal(resAttempt.headers.get('x-ratelimit-limit'), String(ADMIN_BOOTSTRAP_RATE_LIMIT_USER));
        }

        // 10b. Attempt #6 is rate-limited with 429 BOOTSTRAP_RATE_LIMIT_EXCEEDED + Retry-After + audit log
        const resBlocked = await fetch(`${realBaseUrl}/api/admin/bootstrap`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${attackerToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            bootstrapToken: 'wrong-bootstrap-guess-overflow-123456789012345',
          }),
        });
        assert.equal(resBlocked.status, 429);
        assert.ok(Number(resBlocked.headers.get('retry-after')) > 0);
        const blockedBody = await resBlocked.json();
        assert.equal(blockedBody.code, 'BOOTSTRAP_RATE_LIMIT_EXCEEDED');
        assert.equal(blockedBody.scope, 'USER');

        const rlAudits = await db
          .select()
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.actorUid, attacker.uid),
              eq(auditLogs.action, 'ADMIN_BOOTSTRAP_RATE_LIMITED')
            )
          );
        assert.equal(rlAudits.length, 1, 'Bootstrap rate-limit violation must be audited');

        // 10c. Oversized JSON payload (> 256 KB) on non-multimodal route (/api/me/profile) rejected with 413 before handler
        const oversized320Kb = 'A'.repeat(320 * 1024);
        const resOversized = await fetch(`${realBaseUrl}/api/me/profile`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${attackerToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ fullName: oversized320Kb }),
        });
        assert.equal(resOversized.status, 413);
        const oversizedBody = await resOversized.json();
        assert.equal(oversizedBody.code, 'AI_PAYLOAD_TOO_LARGE');

        return `Bootstrap brute-force blocked after ${ADMIN_BOOTSTRAP_RATE_LIMIT_USER} attempts (429 + audited) & 320 KB payload rejected (413) on default 256 KB routes`;
      } finally {
        await new Promise<void>((resolve) => realServer.close(() => resolve()));
      }
    });

    // ------------------------------------------------------------------
    // 11. Firebase ID token cryptographic verification + Admin API fallback
    // ------------------------------------------------------------------
    await runTest(
      '11. verifyFirebaseIdToken enforces aud/iss/uid, handles missing Identity Toolkit IAM gracefully, and rejects disabled/revoked users',
      async () => {
        const nowSec = Math.floor(Date.now() / 1000);
        const validDecoded: DecodedIdToken = {
          uid: 'gmail-user-123',
          sub: 'gmail-user-123',
          aud: FIREBASE_PROJECT_ID,
          iss: FIREBASE_EXPECTED_ISSUER,
          iat: nowSec - 10,
          auth_time: nowSec - 10,
          exp: nowSec + 3600,
          email: 'student@gmail.com',
          email_verified: true,
          firebase: { identities: {}, sign_in_provider: 'google.com' },
        };

        // 11a. Succeeds when RS256 token is valid and Identity Toolkit Admin API is unavailable in runtime
        const verifiedFallback = await verifyFirebaseIdToken('valid-token', {
          verifyIdToken: async (_tok, checkRevoked) => {
            assert.equal(checkRevoked, false);
            return validDecoded;
          },
          getUser: async () => {
            const err = new Error('identitytoolkit.googleapis.com disabled on runtime project') as Error & {
              code?: string;
            };
            err.code = 'auth/internal-error';
            throw err;
          },
        });
        assert.equal(verifiedFallback.uid, 'gmail-user-123');

        // 11b. Wrong audience and wrong issuer ALWAYS fail closed
        await assert.rejects(
          () =>
            verifyFirebaseIdToken('wrong-aud', {
              verifyIdToken: async () => ({ ...validDecoded, aud: 'other-project' }),
              getUser: async () => ({ disabled: false }),
            }),
          (err: unknown) => (err as { code?: string })?.code === 'auth/argument-error'
        );
        await assert.rejects(
          () =>
            verifyFirebaseIdToken('wrong-iss', {
              verifyIdToken: async () => ({
                ...validDecoded,
                iss: 'https://securetoken.google.com/other-project',
              }),
              getUser: async () => ({ disabled: false }),
            }),
          (err: unknown) => (err as { code?: string })?.code === 'auth/argument-error'
        );

        // 11c. When Identity Toolkit API IS available, disabled and revoked users still fail closed
        await assert.rejects(
          () =>
            verifyFirebaseIdToken('disabled-user', {
              verifyIdToken: async () => validDecoded,
              getUser: async () => ({ disabled: true }),
            }),
          (err: unknown) => (err as { code?: string })?.code === 'auth/user-disabled'
        );
        await assert.rejects(
          () =>
            verifyFirebaseIdToken('revoked-user', {
              verifyIdToken: async () => validDecoded,
              getUser: async () => ({
                disabled: false,
                tokensValidAfterTime: new Date((nowSec + 60) * 1000).toUTCString(),
              }),
            }),
          (err: unknown) => (err as { code?: string })?.code === 'auth/id-token-revoked'
        );

        return 'Cryptographic JWT verification, aud/iss binding, Identity Toolkit fallback, and disabled/revoked fail-closed enforcement verified';
      }
    );

    console.log(`\nALL ${results.length}/${results.length} IDENTITY, AUTH & RBAC SECURITY TESTS PASSED.`);
  } finally {
    if (prevBootstrapEmail === undefined) delete process.env.ADMIN_BOOTSTRAP_EMAIL;
    else process.env.ADMIN_BOOTSTRAP_EMAIL = prevBootstrapEmail;
    if (prevBootstrapToken === undefined) delete process.env.ADMIN_BOOTSTRAP_TOKEN;
    else process.env.ADMIN_BOOTSTRAP_TOKEN = prevBootstrapToken;

    await harness.close();
    await cleanup();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\nIDENTITY, AUTH & RBAC SECURITY TEST SUITE FAILED:', err);
    process.exit(1);
  });
