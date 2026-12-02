import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  aiConversations,
  aiDailyQuotaBuckets,
  aiMessages,
  aiQuotaOverrides,
  aiUsageLedger,
  auditLogs,
  mockExamGrades,
  mockExamSessions,
  profiles,
  studentProfiles,
  subscriptions,
} from '../src/db/schema.ts';
import { createMockExamSession, upsertMockExamSessionGrade } from '../src/db/practice.ts';
import {
  appendConversationExchange,
  createConversation,
  deleteConversation,
  getConversationWithMessages,
} from '../src/db/tutor.ts';
import {
  AiQuotaError,
  AiQuotaExceededError,
  AiRequestCancelledError,
  AiRequestTimeoutError,
  AiTrackedEndpoint,
  awaitPendingAiQuotaFinalizations,
  commitAiQuotaReservation,
  executeWithAiQuota,
  getCentralizedDailyAiUsage,
  getUtcQuotaWindow,
  reclaimAllExpiredAiReservations,
  releaseAiQuotaReservation,
  reserveAiQuota,
  resolveServerAiEntitlement,
  upsertAdminAiQuotaOverride,
} from '../src/services/aiQuotaService.ts';
import { GeminiConcurrencyLimiter } from '../src/services/aiSecurityService.ts';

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
  await db.delete(mockExamGrades).where(inArray(mockExamGrades.profileUid, createdUids));
  await db.delete(mockExamSessions).where(inArray(mockExamSessions.profileUid, createdUids));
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

    // TEST 10: Gemini responds before timeout -> persists exchange & consumes 1 quota
    await runTest('10. Gemini responds before timeout -> persists conversation and consumes quota', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });
      const { conversation: conv } = await createConversation(uid, {
        title: 'Before Timeout Session',
        subjectName: 'Mathématiques',
      });
      let capturedSignal: AbortSignal | null = null;

      const result = await executeWithAiQuota({
        uid,
        endpoint: '/api/tutor/solve',
        timeoutMs: 2_000,
        run: async (ctx) => {
          capturedSignal = ctx.signal;
          await new Promise((r) => setTimeout(r, 15));
          ctx.assertNotCancelled();
          const saved = await ctx.runPersist((persistSignal) =>
            appendConversationExchange(
              {
                uid,
                conversationId: conv.id,
                userText: 'Calculer la dérivée de x^2',
                assistantContent: 'La dérivée est 2x.',
                structuredJson: { intro: 'La dérivée est 2x.' },
              },
              { signal: persistSignal }
            )
          );
          return { data: { savedId: saved?.assistantMessage.id ?? 0 }, tokenEstimate: 30 };
        },
      });

      assert.ok(capturedSignal && !(capturedSignal as AbortSignal).aborted);
      assert.ok(result.data.savedId > 0);
      assert.equal(result.usage.consumedToday, 1);
      assert.equal(result.usage.reservedInFlight, 0);

      const details = await getConversationWithMessages(uid, conv.id);
      assert.equal(details?.messages.length, 3, '1 welcome + 2 exchange messages');
      assert.equal(details?.conversation.messageCount, 3);
    });

    // TEST 11 (MOST IMPORTANT): Gemini responds AFTER timeout -> zero late messages, zero late grades, exact quota, zero unhandled rejections
    await runTest(
      '11. Timed-out AI operation resolving later inserts ZERO late messages/grades, keeps exact quota, and emits ZERO unhandled rejections',
      async () => {
        const uid = await createTestUser({ planTier: 'FREE' });
        const { conversation: conv } = await createConversation(uid, {
          title: 'Late Resolution Guard',
          subjectName: 'Mathématiques',
        });
        const session = await createMockExamSession({
          uid,
          subjectName: 'Mathématiques',
          sujetNumber: 1,
          wilayaLabel: 'Alger',
          plannedDurationSeconds: 10_800,
        });

        const unhandledRejections: unknown[] = [];
        const onUnhandled = (reason: unknown) => {
          unhandledRejections.push(reason);
        };
        process.on('unhandledRejection', onUnhandled);

        let resolveLateTutorGemini!: (val: { text: string }) => void;
        let resolveLateExamGemini!: (val: { score: number; feedback: string }) => void;
        let tutorSignalRef: AbortSignal | null = null;
        let examSignalRef: AbortSignal | null = null;
        let tutorPersistAttempted = false;
        let examPersistAttempted = false;

        try {
          // 11a. Tutor operation times out, THEN underlying Gemini promise resolves with a valid response
          await assert.rejects(
            () =>
              executeWithAiQuota({
                uid,
                endpoint: '/api/tutor/solve',
                timeoutMs: 40,
                run: async (ctx) => {
                  tutorSignalRef = ctx.signal;
                  const geminiResult = await new Promise<{ text: string }>((resolve) => {
                    resolveLateTutorGemini = resolve;
                  });
                  // Even if a provider ignores abortSignal and resolves late, runPersist & assertNotCancelled MUST block DB writes
                  ctx.assertNotCancelled();
                  const saved = await ctx.runPersist(async (persistSignal) => {
                    tutorPersistAttempted = true;
                    return appendConversationExchange(
                      {
                        uid,
                        conversationId: conv.id,
                        userText: 'Late user message that must never persist',
                        assistantContent: geminiResult.text,
                        structuredJson: { intro: geminiResult.text },
                      },
                      { signal: persistSignal }
                    );
                  });
                  return { data: saved, tokenEstimate: 50 };
                },
              }),
            (err: unknown) => err instanceof AiRequestTimeoutError && err.statusCode === 504
          );

          // 11b. Exam grading operation times out, THEN underlying Gemini promise resolves with a valid grade
          await assert.rejects(
            () =>
              executeWithAiQuota({
                uid,
                endpoint: '/api/exam/grade',
                timeoutMs: 40,
                run: async (ctx) => {
                  examSignalRef = ctx.signal;
                  const lateGrade = await new Promise<{ score: number; feedback: string }>((resolve) => {
                    resolveLateExamGemini = resolve;
                  });
                  // Deliberately skip assertNotCancelled and go straight to runPersist to prove runPersist alone blocks late writes
                  await ctx.runPersist(async (persistSignal) => {
                    examPersistAttempted = true;
                    return upsertMockExamSessionGrade(
                      {
                        uid,
                        sessionId: session.id,
                        exerciseId: 's1-ex1',
                        score: lateGrade.score,
                        maxScore: 5,
                        criteria: [{ label: 'Q1', awarded: 4, max: 5, comment: 'Late grade' }],
                        feedback: lateGrade.feedback,
                      },
                      { signal: persistSignal }
                    );
                  });
                  return { data: lateGrade, tokenEstimate: 45 };
                },
              }),
            (err: unknown) => err instanceof AiRequestTimeoutError && err.statusCode === 504
          );

          assert.equal((tutorSignalRef as AbortSignal | null)?.aborted, true, 'Tutor AbortSignal must be aborted on timeout');
          assert.equal((examSignalRef as AbortSignal | null)?.aborted, true, 'Exam AbortSignal must be aborted on timeout');

          // NOW deliberately resolve BOTH underlying Gemini promises AFTER timeout
          resolveLateTutorGemini({ text: 'Late Gemini response after timeout' });
          resolveLateExamGemini({ score: 4, feedback: 'Late Gemini grade after timeout' });
          await new Promise((r) => setTimeout(r, 60));
          await awaitPendingAiQuotaFinalizations();

          assert.equal(tutorPersistAttempted, false, 'Late tutor persistence callback must never execute');
          assert.equal(examPersistAttempted, false, 'Late exam grading persistence callback must never execute');

          // Verify ZERO late conversation messages were inserted (only the initial 1 welcome message exists)
          const storedMsgs = await db
            .select()
            .from(aiMessages)
            .where(eq(aiMessages.conversationId, conv.id));
          assert.equal(storedMsgs.length, 1, 'Zero late conversation messages may be inserted after timeout');

          // Verify ZERO late mock exam grading records were created
          const storedGrades = await db
            .select()
            .from(mockExamGrades)
            .where(eq(mockExamGrades.sessionId, session.id));
          assert.equal(storedGrades.length, 0, 'Zero late mock exam grades may be inserted after timeout');

          // Verify exact quota accounting & ledger states
          const usage = await getCentralizedDailyAiUsage(uid);
          assert.equal(usage.consumedToday, 0);
          assert.equal(usage.reservedInFlight, 0);
          assert.equal(usage.remaining, 15);

          const ledgers = await db
            .select()
            .from(aiUsageLedger)
            .where(eq(aiUsageLedger.profileUid, uid));
          assert.equal(ledgers.length, 2);
          assert.ok(ledgers.every((l) => l.status === 'RELEASED'));

          // Verify an already-RELEASED reservation can NEVER be committed later
          await assert.rejects(
            () =>
              commitAiQuotaReservation({
                uid,
                reservationToken: ledgers[0].reservationToken,
                tokenEstimate: 99,
              }),
            (err: unknown) => err instanceof AiQuotaError && err.code === 'RESERVATION_ALREADY_RELEASED'
          );

          assert.equal(unhandledRejections.length, 0, 'Must emit zero unhandled promise rejections');
        } finally {
          process.off('unhandledRejection', onUnhandled);
        }
      }
    );

    // TEST 12: Gemini never responds -> timeout aborts signal, releases quota & concurrency slot, zero unhandled rejections
    await runTest('12. Gemini never responds -> timeout releases quota and concurrency limiter slot cleanly', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });
      const limiter = new GeminiConcurrencyLimiter({ maxGlobal: 2, maxPerUser: 1 });
      let receivedSignal: AbortSignal | null = null;

      await assert.rejects(
        () =>
          executeWithAiQuota({
            uid,
            endpoint: '/api/practice/hint',
            timeoutMs: 40,
            run: async (ctx) =>
              limiter.run(
                uid,
                async () => {
                  receivedSignal = ctx.signal;
                  // Promise that genuinely never settles
                  return new Promise<never>(() => {});
                },
                ctx.signal
              ),
          }),
        (err: unknown) => err instanceof AiRequestTimeoutError
      );

      assert.equal((receivedSignal as AbortSignal | null)?.aborted, true);
      assert.equal(limiter.getSnapshot().activeGlobal, 0, 'Concurrency limiter slot must be released when signal aborts');
      const usage = await getCentralizedDailyAiUsage(uid);
      assert.equal(usage.consumedToday, 0);
      assert.equal(usage.reservedInFlight, 0);
    });

    // TEST 13: Database persistence fails after Gemini succeeds -> rollback & quota released
    await runTest('13. Database persistence failure after Gemini succeeds rolls back DB and releases quota', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });
      const { conversation: conv } = await createConversation(uid, {
        title: 'DB Fail After Gemini',
        subjectName: 'Physique',
      });

      await assert.rejects(
        () =>
          executeWithAiQuota({
            uid,
            endpoint: '/api/tutor/solve',
            timeoutMs: 2_000,
            run: async (ctx) => {
              await ctx.runPersist((persistSignal) =>
                appendConversationExchange(
                  {
                    uid,
                    conversationId: conv.id,
                    userText: 'Explain Newton 2nd law',
                    assistantContent: 'F = ma',
                    structuredJson: { intro: 'F = ma' },
                  },
                  {
                    signal: persistSignal,
                    beforeCommitHook: async () => {
                      throw new Error('SIMULATED_PG_COMMIT_FAILURE');
                    },
                  }
                )
              );
              return { data: { ok: true }, tokenEstimate: 20 };
            },
          }),
        /Unable to save AI conversation messages/
      );

      const msgs = await db.select().from(aiMessages).where(eq(aiMessages.conversationId, conv.id));
      assert.equal(msgs.length, 1, 'Failed persistence transaction must roll back all inserted messages (only welcome remains)');
      const usage = await getCentralizedDailyAiUsage(uid);
      assert.equal(usage.consumedToday, 0);
      assert.equal(usage.reservedInFlight, 0);
    });

    // TEST 14: Database persistence delayed beyond timeout (abortable rollback + non-cancellable commit consistency)
    await runTest('14. Database persistence delayed beyond timeout maintains strict DB and quota consistency', async () => {
      const uid = await createTestUser({ planTier: 'FREE' });
      const { conversation: conv } = await createConversation(uid, {
        title: 'Delayed Persistence Session',
        subjectName: 'Mathématiques',
      });

      // 14a. Signal-aware DB transaction delayed beyond timeout: reservation is HELD until rollback, then RELEASED
      let releaseSlowDbHook!: () => void;
      let hookEnteredResolve!: () => void;
      const hookEntered = new Promise<void>((r) => {
        hookEnteredResolve = r;
      });

      const execPromiseA = executeWithAiQuota({
        uid,
        endpoint: '/api/tutor/solve',
        timeoutMs: 300,
        run: async (ctx) => {
          const saved = await ctx.runPersist((persistSignal) =>
            appendConversationExchange(
              {
                uid,
                conversationId: conv.id,
                userText: 'Slow DB tx that must roll back on timeout',
                assistantContent: 'Should roll back',
                structuredJson: { intro: 'Should roll back' },
              },
              {
                signal: persistSignal,
                beforeCommitHook: async () => {
                  hookEnteredResolve();
                  await new Promise<void>((resolve) => {
                    releaseSlowDbHook = resolve;
                  });
                },
              }
            )
          );
          return { data: saved, tokenEstimate: 40 };
        },
      });
      execPromiseA.catch(() => {});

      await hookEntered;
      await assert.rejects(
        () => execPromiseA,
        (err: unknown) => err instanceof AiRequestTimeoutError
      );

      // While DB tx is still open, reservation MUST NOT be prematurely released
      const midUsage = await getCentralizedDailyAiUsage(uid);
      assert.equal(midUsage.reservedInFlight, 1, 'Reservation must remain RESERVED while in-flight DB tx is still open');
      assert.equal(midUsage.consumedToday, 0);

      // Unblock beforeCommitHook -> appendConversationExchange detects signal.aborted and rolls back tx
      releaseSlowDbHook();
      await awaitPendingAiQuotaFinalizations();

      const msgsAfterRollback = await db
        .select()
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, conv.id));
      assert.equal(msgsAfterRollback.length, 1, 'Delayed abort-aware DB tx must roll back cleanly (only welcome remains)');

      const usageAfterRollback = await getCentralizedDailyAiUsage(uid);
      assert.equal(usageAfterRollback.consumedToday, 0);
      assert.equal(usageAfterRollback.reservedInFlight, 0);

      // 14b. Non-cancellable late persistence that commits despite timeout -> quota MUST be consumed to match persisted side effect
      let finishUnabortableWrite!: () => void;
      let nonAbortableEnteredResolve!: () => void;
      const nonAbortableEntered = new Promise<void>((r) => {
        nonAbortableEnteredResolve = r;
      });

      const execPromiseB = executeWithAiQuota({
        uid,
        endpoint: '/api/tutor/solve',
        timeoutMs: 300,
        run: async (ctx) => {
          const saved = await ctx.runPersist(async () => {
            nonAbortableEnteredResolve();
            await new Promise<void>((resolve) => {
              finishUnabortableWrite = resolve;
            });
            // Simulates a side effect that ignored AbortSignal and committed anyway
            return { committedAnyway: true };
          });
          return { data: saved, tokenEstimate: 35 };
        },
      });
      execPromiseB.catch(() => {});

      await nonAbortableEntered;
      await assert.rejects(
        () => execPromiseB,
        (err: unknown) => err instanceof AiRequestTimeoutError
      );

      const usageWhileCommitting = await getCentralizedDailyAiUsage(uid);
      assert.equal(usageWhileCommitting.reservedInFlight, 1);

      finishUnabortableWrite();
      await awaitPendingAiQuotaFinalizations();

      const usageAfterLateCommit = await getCentralizedDailyAiUsage(uid);
      assert.equal(
        usageAfterLateCommit.consumedToday,
        1,
        'If a non-cancellable persistence step commits after timeout, quota must be consumed rather than released'
      );
      assert.equal(usageAfterLateCommit.reservedInFlight, 0);
    });

    // TEST 15: Client disconnects during AI execution + cancellation never releases already-CONSUMED reservation
    await runTest(
      '15. Client disconnect cancels in-flight AI work safely and post-commit abort never releases consumed quota',
      async () => {
        const uid = await createTestUser({ planTier: 'FREE' });
        const { conversation: conv } = await createConversation(uid, {
          title: 'Client Disconnect Session',
          subjectName: 'Sciences',
        });

        // 15a. Already-disconnected client never reserves quota
        const preAborted = new AbortController();
        preAborted.abort(new AiRequestCancelledError('Client disconnected before start'));
        await assert.rejects(
          () =>
            executeWithAiQuota({
              uid,
              endpoint: '/api/tutor/solve',
              signal: preAborted.signal,
              run: async () => ({ data: { ok: true } }),
            }),
          (err: unknown) => err instanceof AiRequestCancelledError && err.statusCode === 499
        );
        const ledgersAfterPreAbort = await db
          .select()
          .from(aiUsageLedger)
          .where(eq(aiUsageLedger.profileUid, uid));
        assert.equal(ledgersAfterPreAbort.length, 0, 'Pre-aborted request must never insert a quota ledger row');

        // 15b. Client disconnects mid-flight during Gemini call
        const clientController = new AbortController();
        let resolveGeminiAfterDisconnect!: (val: string) => void;
        let runEnteredResolve!: () => void;
        const runEntered = new Promise<void>((r) => {
          runEnteredResolve = r;
        });
        let signalObserved: AbortSignal | null = null;

        const inflightPromise = executeWithAiQuota({
          uid,
          endpoint: '/api/tutor/solve',
          signal: clientController.signal,
          timeoutMs: 5_000,
          run: async (ctx) => {
            signalObserved = ctx.signal;
            runEnteredResolve();
            const answer = await new Promise<string>((resolve) => {
              resolveGeminiAfterDisconnect = resolve;
            });
            await ctx.runPersist((persistSignal) =>
              appendConversationExchange(
                {
                  uid,
                  conversationId: conv.id,
                  userText: 'Disconnected prompt',
                  assistantContent: answer,
                  structuredJson: { intro: answer },
                },
                { signal: persistSignal }
              )
            );
            return { data: { answer } };
          },
        });

        await runEntered;
        clientController.abort(new AiRequestCancelledError('Client socket closed'));

        await assert.rejects(
          () => inflightPromise,
          (err: unknown) => err instanceof AiRequestCancelledError && err.statusCode === 499
        );
        assert.equal((signalObserved as AbortSignal | null)?.aborted, true);

        // Late Gemini response after client disconnect cannot persist
        resolveGeminiAfterDisconnect('Late answer after client disconnect');
        await new Promise((r) => setTimeout(r, 40));

        const msgs = await db.select().from(aiMessages).where(eq(aiMessages.conversationId, conv.id));
        assert.equal(msgs.length, 1, 'Disconnected client must insert zero messages (only welcome remains)');
        const usageAfterDisconnect = await getCentralizedDailyAiUsage(uid);
        assert.equal(usageAfterDisconnect.consumedToday, 0);
        assert.equal(usageAfterDisconnect.reservedInFlight, 0);

        // 15c. Cancellation AFTER commit NEVER releases an already-CONSUMED reservation
        const postCommitController = new AbortController();
        const committed = await executeWithAiQuota({
          uid,
          endpoint: '/api/tutor/solve',
          signal: postCommitController.signal,
          run: async () => ({ data: { done: true }, tokenEstimate: 15 }),
        });
        assert.equal(committed.usage.consumedToday, 1);

        postCommitController.abort(new AiRequestCancelledError('Late post-commit disconnect'));
        await releaseAiQuotaReservation({
          uid,
          reservationToken: committed.reservationToken,
          failureReason: 'Late cancel attempt after CONSUMED',
        });

        const usageAfterPostCommitAbort = await getCentralizedDailyAiUsage(uid);
        assert.equal(
          usageAfterPostCommitAbort.consumedToday,
          1,
          'An already-CONSUMED reservation must never be released by late cancellation'
        );
        assert.equal(usageAfterPostCommitAbort.reservedInFlight, 0);
      }
    );

    // TEST 16: Idempotency retry after timeout + duplicate retry + concurrent race on same conversation
    await runTest(
      '16. Idempotency retry after timeout and two concurrent requests racing on the same conversation preserve exact messages and quota',
      async () => {
        const uid = await createTestUser({ planTier: 'FREE' });
        const { conversation: conv } = await createConversation(uid, {
          title: 'Race & Idempotency Session',
          subjectName: 'Mathématiques',
        });
        const idemKey = `retry-after-timeout-${crypto.randomUUID()}`;

        // 16a. First attempt times out -> releases reservation
        await assert.rejects(
          () =>
            executeWithAiQuota({
              uid,
              endpoint: '/api/tutor/solve',
              idempotencyKey: idemKey,
              requestPayloadForHash: { conversationId: conv.id, prompt: 'Solve ln(x)=1' },
              timeoutMs: 35,
              run: async () => new Promise<never>(() => {}),
            }),
          (err: unknown) => err instanceof AiRequestTimeoutError
        );

        // 16b. Retry with exact same idempotency key succeeds and persists 1 exchange
        let persistCount = 0;
        const firstSuccess = await executeWithAiQuota({
          uid,
          endpoint: '/api/tutor/solve',
          idempotencyKey: idemKey,
          requestPayloadForHash: { conversationId: conv.id, prompt: 'Solve ln(x)=1' },
          timeoutMs: 2_000,
          run: async (ctx) => {
            persistCount += 1;
            const saved = await ctx.runPersist((persistSignal) =>
              appendConversationExchange(
                {
                  uid,
                  conversationId: conv.id,
                  userText: 'Solve ln(x)=1',
                  assistantContent: 'x = e',
                  structuredJson: { intro: 'x = e' },
                  idempotencyKey: idemKey,
                },
                { signal: persistSignal }
              )
            );
            return {
              data: { answer: 'x = e', assistantMessageId: saved?.assistantMessage.id ?? 0 },
              tokenEstimate: 25,
            };
          },
        });
        assert.equal(firstSuccess.idempotentReplay, false);
        assert.equal(firstSuccess.usage.consumedToday, 1);

        // 16c. Duplicate retry with same idempotency key replays cached response without re-running or duplicating messages
        const replay = await executeWithAiQuota<{ assistantMessageId: number }>({
          uid,
          endpoint: '/api/tutor/solve',
          idempotencyKey: idemKey,
          requestPayloadForHash: { conversationId: conv.id, prompt: 'Solve ln(x)=1' },
          timeoutMs: 2_000,
          run: async () => {
            persistCount += 1;
            throw new Error('Should not re-run on idempotent replay');
          },
        });
        assert.equal(replay.idempotentReplay, true);
        assert.equal(replay.data.assistantMessageId, firstSuccess.data.assistantMessageId);
        assert.equal(persistCount, 1);

        // 16d. Two requests race concurrently against the exact same conversation
        const [raceA, raceB] = await Promise.all([
          executeWithAiQuota({
            uid,
            endpoint: '/api/tutor/solve',
            idempotencyKey: `race-a-${crypto.randomUUID()}`,
            requestPayloadForHash: { conversationId: conv.id, prompt: 'Turn A' },
            timeoutMs: 3_000,
            run: async (ctx) => {
              const saved = await ctx.runPersist((persistSignal) =>
                appendConversationExchange(
                  {
                    uid,
                    conversationId: conv.id,
                    userText: 'Turn A',
                    assistantContent: 'Answer A',
                    structuredJson: { intro: 'Answer A' },
                  },
                  { signal: persistSignal }
                )
              );
              return { data: { turn: 'A', count: saved?.conversation.messageCount }, tokenEstimate: 20 };
            },
          }),
          executeWithAiQuota({
            uid,
            endpoint: '/api/tutor/solve',
            idempotencyKey: `race-b-${crypto.randomUUID()}`,
            requestPayloadForHash: { conversationId: conv.id, prompt: 'Turn B' },
            timeoutMs: 3_000,
            run: async (ctx) => {
              const saved = await ctx.runPersist((persistSignal) =>
                appendConversationExchange(
                  {
                    uid,
                    conversationId: conv.id,
                    userText: 'Turn B',
                    assistantContent: 'Answer B',
                    structuredJson: { intro: 'Answer B' },
                  },
                  { signal: persistSignal }
                )
              );
              return { data: { turn: 'B', count: saved?.conversation.messageCount }, tokenEstimate: 20 };
            },
          }),
        ]);

        assert.equal(raceA.idempotentReplay, false);
        assert.equal(raceB.idempotentReplay, false);

        const finalConv = await getConversationWithMessages(uid, conv.id);
        assert.equal(finalConv?.messages.length, 7, '1 welcome + 1 idempotent exchange + 2 racing exchanges = 7 messages');
        assert.equal(
          finalConv?.conversation.messageCount,
          7,
          'Authoritative messageCount must match actual stored message count under concurrent races'
        );

        const finalUsage = await getCentralizedDailyAiUsage(uid);
        assert.equal(finalUsage.consumedToday, 3, '1 idempotent + 2 racing turns = 3 consumed quota units');
        assert.equal(finalUsage.reservedInFlight, 0);
      }
    );

    console.log('\nALL 16 AI QUOTA SECURITY & CANCELLATION INTEGRITY TESTS PASSED');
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
