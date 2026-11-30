import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  aiConversations,
  aiDailyQuotaBuckets,
  aiQuotaOverrides,
  aiUsageLedger,
  auditLogs,
  profiles,
  studentProfiles,
  subscriptions,
} from '../src/db/schema.ts';
import { appendConversationExchange, createConversation, deleteConversation } from '../src/db/tutor.ts';
import {
  AiQuotaError,
  AiQuotaExceededError,
  AiRequestTimeoutError,
  AiTrackedEndpoint,
  commitAiQuotaReservation,
  executeWithAiQuota,
  getCentralizedDailyAiUsage,
  getUtcQuotaWindow,
  reclaimAllExpiredAiReservations,
  reserveAiQuota,
  resolveServerAiEntitlement,
  upsertAdminAiQuotaOverride,
} from '../src/services/aiQuotaService.ts';

const ALL_ENDPOINTS: AiTrackedEndpoint[] = [
  '/api/tutor/solve',
  '/api/tutor/generate-artifact',
  '/api/practice/submit-answer',
  '/api/practice/hint',
  '/api/exam/grade',
  '/api/dashboard/study-companion',
];

const createdUids: string[] = [];

async function createTestUser(options?: {
  role?: 'STUDENT' | 'ADMIN';
  planTier?: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
}): Promise<string> {
  const uid = `ai-quota-test-${crypto.randomUUID()}`;
  const role = options?.role ?? 'STUDENT';
  const planTier = options?.planTier ?? 'FREE';
  createdUids.push(uid);

  await db.insert(profiles).values({
    uid,
    email: `${uid}@test.fahamni.dz`,
    fullName: `Quota Test ${role}`,
    role,
    preferredLang: 'fr',
    isActive: true,
  });

  await db.insert(studentProfiles).values({
    profileUid: uid,
    educationLevel: 'BAC',
    academicYear: '3AS',
    branch: 'Sciences Expérimentales',
    targetGrade: 16,
    dailyGoalMinutes: 60,
    planTier,
  });

  return uid;
}

async function cleanupTestUsers() {
  if (createdUids.length === 0) return;
  await db.delete(auditLogs).where(inArray(auditLogs.actorUid, createdUids));
  await db.delete(auditLogs).where(inArray(auditLogs.entityId, createdUids));
  await db.delete(aiQuotaOverrides).where(inArray(aiQuotaOverrides.profileUid, createdUids));
  await db.delete(aiUsageLedger).where(inArray(aiUsageLedger.profileUid, createdUids));
  await db.delete(aiDailyQuotaBuckets).where(inArray(aiDailyQuotaBuckets.profileUid, createdUids));
  await db.delete(aiConversations).where(inArray(aiConversations.profileUid, createdUids));
  await db.delete(subscriptions).where(inArray(subscriptions.profileUid, createdUids));
  await db.delete(studentProfiles).where(inArray(studentProfiles.profileUid, createdUids));
  await db.delete(profiles).where(inArray(profiles.uid, createdUids));
}

async function runTest(name: string, fn: () => Promise<void>) {
  const start = Date.now();
  await fn();
  console.log(`PASS [${Date.now() - start}ms] ${name}`);
}

async function main() {
  try {
    // TEST 1: Parallel concurrency across ALL 6 AI endpoints cannot exceed configured quota
    await runTest('1. Parallel requests across all 6 AI endpoints cannot exceed FREE limit (15)', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });

      const results = await Promise.allSettled(
        Array.from({ length: 30 }, (_, idx) => {
          const endpoint = ALL_ENDPOINTS[idx % ALL_ENDPOINTS.length];
          return executeWithAiQuota({
            uid,
            endpoint,
            run: async () => {
              // Simulate variable Gemini latency so reservations overlap in-flight
              await new Promise((r) => setTimeout(r, 20 + (idx % 5) * 10));
              return { data: { ok: true, idx, endpoint }, tokenEstimate: 120 };
            },
          });
        })
      );

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected'
      );

      assert.equal(fulfilled.length, 15, `Expected exactly 15 succeeded, got ${fulfilled.length}`);
      assert.equal(rejected.length, 15, `Expected exactly 15 rejected, got ${rejected.length}`);

      for (const rej of rejected) {
        assert.ok(
          rej.reason instanceof AiQuotaExceededError,
          `Expected AiQuotaExceededError, got ${String(rej.reason)}`
        );
        assert.equal(rej.reason.statusCode, 429);
        assert.equal(rej.reason.code, 'AI_DAILY_QUOTA_EXCEEDED');
        assert.equal(rej.reason.usage.dailyLimit, 15);
        assert.equal(rej.reason.usage.usedToday, 15);
        assert.equal(rej.reason.usage.remaining, 0);
        assert.ok(rej.reason.usage.resetsAtIso.endsWith('T00:00:00.000Z'));
        assert.ok(rej.reason.usage.retryAfterSeconds >= 1);
      }

      const usage = await getCentralizedDailyAiUsage(uid);
      assert.equal(usage.consumedToday, 15);
      assert.equal(usage.reservedInFlight, 0);
      assert.equal(usage.usedToday, 15);
      assert.equal(usage.remaining, 0);

      const ledgerRows = await db
        .select()
        .from(aiUsageLedger)
        .where(eq(aiUsageLedger.profileUid, uid));
      assert.equal(ledgerRows.length, 15);
      assert.ok(ledgerRows.every((r) => r.status === 'CONSUMED'));
    });

    // TEST 2: All 6 endpoints enforce identical entitlement & consistent 429 payload once exhausted
    await runTest('2. All 6 AI endpoints enforce the exact same entitlement rules & 429 response', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });

      // Exhaust all 15 via /api/tutor/solve
      for (let i = 0; i < 15; i++) {
        await executeWithAiQuota({
          uid,
          endpoint: '/api/tutor/solve',
          run: async () => ({ data: { step: i }, tokenEstimate: 50 }),
        });
      }

      const seenResetIsos = new Set<string>();
      for (const endpoint of ALL_ENDPOINTS) {
        let caught: unknown;
        try {
          await executeWithAiQuota({
            uid,
            endpoint,
            run: async () => ({ data: { shouldNotRun: true } }),
          });
        } catch (err) {
          caught = err;
        }
        assert.ok(
          caught instanceof AiQuotaExceededError,
          `Endpoint ${endpoint} must reject with AiQuotaExceededError`
        );
        assert.equal(caught.statusCode, 429);
        assert.equal(caught.code, 'AI_DAILY_QUOTA_EXCEEDED');
        assert.equal(caught.usage.usedToday, 15);
        assert.equal(caught.usage.dailyLimit, 15);
        assert.equal(caught.usage.remaining, 0);
        assert.equal(caught.usage.planTier, 'FREE');
        seenResetIsos.add(caught.usage.resetsAtIso);
      }
      assert.equal(seenResetIsos.size, 1, 'All endpoints must report the exact same UTC reset timestamp');
    });

    // TEST 3: Server-side subscription tiers & immunity to conversation deletion
    await runTest('3. Server-side subscription entitlements (FREE/STUDENT_PRO/PREMIUM/expired) & conversation-delete immunity', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });

      // Base FREE
      let ent = await resolveServerAiEntitlement(db, uid);
      assert.equal(ent.planTier, 'FREE');
      assert.equal(ent.dailyLimit, 15);

      // Active STUDENT_PRO subscription
      const future = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000);
      await db.insert(subscriptions).values({
        profileUid: uid,
        planTier: 'STUDENT_PRO',
        status: 'ACTIVE',
        priceDzd: 1900,
        aiDailyLimit: 100,
        currentPeriodEnd: future,
      });
      ent = await resolveServerAiEntitlement(db, uid);
      assert.equal(ent.planTier, 'STUDENT_PRO');
      assert.equal(ent.dailyLimit, 100);

      // Active PREMIUM subscription
      await db
        .update(subscriptions)
        .set({ status: 'EXPIRED' })
        .where(eq(subscriptions.profileUid, uid));
      await db.insert(subscriptions).values({
        profileUid: uid,
        planTier: 'PREMIUM',
        status: 'ACTIVE',
        priceDzd: 3500,
        aiDailyLimit: 500,
        currentPeriodEnd: future,
      });
      ent = await resolveServerAiEntitlement(db, uid);
      assert.equal(ent.planTier, 'PREMIUM');
      assert.equal(ent.dailyLimit, 500);

      // Expired PREMIUM period must fall back strictly to FREE (15)
      await db
        .update(subscriptions)
        .set({ currentPeriodEnd: new Date(Date.now() - 60_000) })
        .where(and(eq(subscriptions.profileUid, uid), eq(subscriptions.status, 'ACTIVE')));
      ent = await resolveServerAiEntitlement(db, uid);
      assert.equal(ent.planTier, 'FREE');
      assert.equal(ent.dailyLimit, 15);

      // Conversation deletion must NOT reset daily AI usage
      const createdConv = await createConversation(uid, {
        title: 'Quota persistence check',
        subjectName: 'Mathématiques',
      });
      await executeWithAiQuota({
        uid,
        endpoint: '/api/tutor/solve',
        run: async () => ({ data: { intro: 'Solved' }, tokenEstimate: 80 }),
      });
      await appendConversationExchange({
        uid,
        conversationId: createdConv.conversation.id,
        userText: 'Solve x^2 = 4',
        assistantContent: 'x = 2 or -2',
        structuredJson: null,
      });
      await deleteConversation(uid, createdConv.conversation.id);

      const usageAfterDelete = await getCentralizedDailyAiUsage(uid);
      assert.equal(usageAfterDelete.consumedToday, 1);
      assert.equal(usageAfterDelete.usedToday, 1);
    });

    // TEST 4: Failed Gemini calls & timeouts release reservations and do NOT consume quota
    await runTest('4. Gemini failures and request timeouts release reservations cleanly', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });

      // 4a. Gemini failure
      await assert.rejects(
        () =>
          executeWithAiQuota({
            uid,
            endpoint: '/api/practice/hint',
            run: async () => {
              throw new Error('Gemini 503 Service Unavailable');
            },
          }),
        /503 Service Unavailable/
      );

      let usage = await getCentralizedDailyAiUsage(uid);
      assert.equal(usage.consumedToday, 0);
      assert.equal(usage.reservedInFlight, 0);
      assert.equal(usage.remaining, 15);

      // 4b. Timeout guard
      await assert.rejects(
        () =>
          executeWithAiQuota({
            uid,
            endpoint: '/api/exam/grade',
            timeoutMs: 1_000,
            run: async () => {
              await new Promise((r) => setTimeout(r, 1_500));
              return { data: { score: 4 } };
            },
          }),
        (err: unknown) =>
          err instanceof AiRequestTimeoutError &&
          err.statusCode === 504 &&
          err.code === 'AI_REQUEST_TIMEOUT'
      );

      usage = await getCentralizedDailyAiUsage(uid);
      assert.equal(usage.consumedToday, 0);
      assert.equal(usage.reservedInFlight, 0);
      assert.equal(usage.remaining, 15);

      const ledgers = await db
        .select()
        .from(aiUsageLedger)
        .where(eq(aiUsageLedger.profileUid, uid))
        .orderBy(desc(aiUsageLedger.id));
      assert.equal(ledgers.length, 2);
      assert.ok(ledgers.every((r) => r.status === 'RELEASED'));
    });

    // TEST 5: Server restart / expired reservation lease reclamation
    await runTest('5. Server restart recovery reclaims expired RESERVED leases automatically', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });
      const now = new Date();
      const window = getUtcQuotaWindow(now);

      await db.insert(aiDailyQuotaBuckets).values({
        profileUid: uid,
        quotaDateUtc: window.quotaDateUtc,
        consumedUnits: 0,
        reservedUnits: 3,
        effectiveLimit: 15,
      });

      await db.insert(aiUsageLedger).values({
        reservationToken: `aiq_crash_${crypto.randomUUID()}`,
        profileUid: uid,
        quotaDateUtc: window.quotaDateUtc,
        endpoint: '/api/tutor/solve',
        units: 3,
        planTier: 'FREE',
        dailyLimitSnapshot: 15,
        status: 'RESERVED',
        expiresAt: new Date(now.getTime() - 10_000), // expired 10s ago
      });

      const reclaimed = await reclaimAllExpiredAiReservations(now);
      assert.ok(reclaimed >= 1, `Expected at least 1 reclaimed reservation, got ${reclaimed}`);

      const usage = await getCentralizedDailyAiUsage(uid, now);
      assert.equal(usage.consumedToday, 0);
      assert.equal(usage.reservedInFlight, 0);
      assert.equal(usage.remaining, 15);

      const [ledger] = await db
        .select()
        .from(aiUsageLedger)
        .where(eq(aiUsageLedger.profileUid, uid));
      assert.equal(ledger.status, 'EXPIRED');
    });

    // TEST 6: Duplicate submissions, retry replay, payload mismatch, in-flight conflict, retry after failure
    await runTest('6. Idempotency prevents duplicate quota charges on retries and rejects conflicts', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });

      // 6a. Same Idempotency-Key + same payload replays cached response with 0 extra charge
      let geminiCalls = 0;
      const first = await executeWithAiQuota({
        uid,
        endpoint: '/api/tutor/generate-artifact',
        idempotencyKey: 'idem-quiz-2026-001',
        requestPayloadForHash: { mode: 'QUIZ', topic: 'Nombres Complexes' },
        run: async () => {
          geminiCalls++;
          return { data: { title: 'Quiz Complexes', count: 4 }, tokenEstimate: 100 };
        },
      });
      assert.equal(first.idempotentReplay, false);
      assert.equal(first.usage.consumedToday, 1);

      const second = await executeWithAiQuota({
        uid,
        endpoint: '/api/tutor/generate-artifact',
        idempotencyKey: 'idem-quiz-2026-001',
        requestPayloadForHash: { mode: 'QUIZ', topic: 'Nombres Complexes' },
        run: async () => {
          geminiCalls++;
          return { data: { title: 'Should never execute' } };
        },
      });
      assert.equal(second.idempotentReplay, true);
      assert.deepEqual(second.data, { title: 'Quiz Complexes', count: 4 });
      assert.equal(geminiCalls, 1, 'Gemini must not be invoked again on idempotent replay');
      assert.equal(second.usage.consumedToday, 1);

      // 6b. Same Idempotency-Key with DIFFERENT payload -> 409 IDEMPOTENCY_KEY_CONFLICT
      await assert.rejects(
        () =>
          executeWithAiQuota({
            uid,
            endpoint: '/api/tutor/generate-artifact',
            idempotencyKey: 'idem-quiz-2026-001',
            requestPayloadForHash: { mode: 'QUIZ', topic: 'Suites Numériques' },
            run: async () => ({ data: { bad: true } }),
          }),
        (err: unknown) =>
          err instanceof AiQuotaError &&
          err.statusCode === 409 &&
          err.code === 'IDEMPOTENCY_KEY_CONFLICT'
      );

      // 6c. Concurrent duplicate in-flight key -> 409 AI_REQUEST_IN_PROGRESS
      const inflightResults = await Promise.allSettled([
        executeWithAiQuota({
          uid,
          endpoint: '/api/practice/hint',
          idempotencyKey: 'idem-inflight-2026-001',
          requestPayloadForHash: { questionPrompt: 'Compute derivative of ln(x)' },
          run: async () => {
            await new Promise((r) => setTimeout(r, 250));
            return { data: { hint: 'Use 1/x' } };
          },
        }),
        (async () => {
          await new Promise((r) => setTimeout(r, 40));
          return executeWithAiQuota({
            uid,
            endpoint: '/api/practice/hint',
            idempotencyKey: 'idem-inflight-2026-001',
            requestPayloadForHash: { questionPrompt: 'Compute derivative of ln(x)' },
            run: async () => ({ data: { hint: 'Duplicate' } }),
          });
        })(),
      ]);

      const inflightOk = inflightResults.filter((r) => r.status === 'fulfilled');
      const inflightErr = inflightResults.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected'
      );
      assert.equal(inflightOk.length, 1);
      assert.equal(inflightErr.length, 1);
      assert.ok(
        inflightErr[0].reason instanceof AiQuotaError &&
          inflightErr[0].reason.statusCode === 409 &&
          inflightErr[0].reason.code === 'AI_REQUEST_IN_PROGRESS'
      );

      // 6d. Retry same key after a failed Gemini call succeeds and charges 1 unit total
      await assert.rejects(
        () =>
          executeWithAiQuota({
            uid,
            endpoint: '/api/practice/submit-answer',
            idempotencyKey: 'idem-retry-after-fail-001',
            requestPayloadForHash: { exerciseId: 10, answer: 'x = 5' },
            run: async () => {
              throw new Error('Transient network reset');
            },
          }),
        /Transient network reset/
      );

      const retried = await executeWithAiQuota({
        uid,
        endpoint: '/api/practice/submit-answer',
        idempotencyKey: 'idem-retry-after-fail-001',
        requestPayloadForHash: { exerciseId: 10, answer: 'x = 5' },
        run: async () => ({ data: { score: 4, feedback: 'Correct' } }),
      });
      assert.equal(retried.idempotentReplay, false);
      assert.equal(retried.usage.consumedToday, 3); // 1 from 6a + 1 from 6c + 1 from 6d
    });

    // TEST 7: Partial DB failure during commit rolls back atomically & releases reservation
    await runTest('7. Partial DB failure during commit rolls back cleanly without corrupting quota', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });

      await assert.rejects(
        () =>
          executeWithAiQuota({
            uid,
            endpoint: '/api/dashboard/study-companion',
            run: async () => ({ data: { subTopicTitle: 'Intégration par parties' } }),
            internalOptions: {
              beforeCommitHook: async () => {
                throw new Error('Simulated PostgreSQL commit failure');
              },
            },
          }),
        /Simulated PostgreSQL commit failure/
      );

      const usage = await getCentralizedDailyAiUsage(uid);
      assert.equal(usage.consumedToday, 0);
      assert.equal(usage.reservedInFlight, 0);
      assert.equal(usage.remaining, 15);

      const [ledger] = await db
        .select()
        .from(aiUsageLedger)
        .where(eq(aiUsageLedger.profileUid, uid));
      assert.equal(ledger.status, 'RELEASED');
    });

    // TEST 8: Server-authorized administrative quota exceptions & RBAC enforcement
    await runTest('8. Admin quota exceptions enforce server-side ADMIN RBAC and audit logging', async () => {
      const studentUid = await createTestUser({ role: 'STUDENT', planTier: 'FREE' });
      const adminUid = await createTestUser({ role: 'ADMIN', planTier: 'FREE' });

      // Non-admin must be rejected with 403
      await assert.rejects(
        () =>
          upsertAdminAiQuotaOverride({
            actorUid: studentUid,
            targetUid: studentUid,
            overrideDailyLimit: 500,
            isUnlimited: false,
            reason: 'Self-elevation attempt',
          }),
        (err: unknown) =>
          err instanceof AiQuotaError && err.statusCode === 403 && err.code === 'ADMIN_REQUIRED'
      );

      // Admin grants custom daily limit of 25
      const customRes = await upsertAdminAiQuotaOverride({
        actorUid: adminUid,
        targetUid: studentUid,
        overrideDailyLimit: 25,
        isUnlimited: false,
        reason: 'BAC exam prep scholarship exception',
      });
      assert.equal(customRes.entitlement.dailyLimit, 25);
      assert.equal(customRes.entitlement.adminExceptionApplied, true);
      assert.equal(customRes.entitlement.isUnlimited, false);

      // Admin grants unlimited exception
      const unlimitedRes = await upsertAdminAiQuotaOverride({
        actorUid: adminUid,
        targetUid: studentUid,
        overrideDailyLimit: null,
        isUnlimited: true,
        reason: 'Pilot QA tester',
      });
      assert.equal(unlimitedRes.entitlement.isUnlimited, true);
      assert.equal(unlimitedRes.entitlement.adminExceptionApplied, true);

      // Admin clears override -> returns to FREE (15)
      const clearedRes = await upsertAdminAiQuotaOverride({
        actorUid: adminUid,
        targetUid: studentUid,
        overrideDailyLimit: null,
        isUnlimited: false,
        reason: 'Exception ended',
      });
      assert.equal(clearedRes.entitlement.dailyLimit, 15);
      assert.equal(clearedRes.entitlement.adminExceptionApplied, false);
      assert.equal(clearedRes.entitlement.isUnlimited, false);

      const audits = await db
        .select()
        .from(auditLogs)
        .where(and(eq(auditLogs.actorUid, adminUid), eq(auditLogs.entityType, 'ai_quota_override')));
      assert.equal(audits.length, 3);
    });

    // TEST 9: Consistent UTC daily reset boundary
    await runTest('9. UTC daily quota window resets cleanly at 00:00:00.000Z', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });
      const dayOne = new Date('2026-12-01T23:59:30.000Z');
      const dayTwo = new Date('2026-12-02T00:00:05.000Z');

      const res = await reserveAiQuota({
        uid,
        endpoint: '/api/tutor/solve',
        units: 2,
        now: dayOne,
      });
      const committed = await commitAiQuotaReservation({
        uid,
        reservationToken: res.reservationToken,
        now: dayOne,
      });

      assert.equal(committed.quotaDateUtc, '2026-12-01');
      assert.equal(committed.usedToday, 2);
      assert.equal(committed.remaining, 13);
      assert.equal(committed.resetsAtIso, '2026-12-02T00:00:00.000Z');

      const nextDayUsage = await getCentralizedDailyAiUsage(uid, dayTwo);
      assert.equal(nextDayUsage.quotaDateUtc, '2026-12-02');
      assert.equal(nextDayUsage.usedToday, 0);
      assert.equal(nextDayUsage.remaining, 15);
      assert.equal(nextDayUsage.resetsAtIso, '2026-12-03T00:00:00.000Z');
    });

    console.log('\nALL 9 AI QUOTA SECURITY & RELIABILITY TESTS PASSED');
  } finally {
    await cleanupTestUsers();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('AI QUOTA TEST SUITE FAILED:', err);
    process.exit(1);
  });
