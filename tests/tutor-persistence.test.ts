import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  aiConversations,
  aiMessages,
  auditLogs,
  profiles,
} from '../src/db/schema.ts';
import { getOrCreateUserAccount } from '../src/db/users.ts';
import {
  MAX_USER_MESSAGE_CHARS,
  TutorPersistenceError,
  appendConversationExchange,
  assertConversationWritable,
  createConversation,
  deleteConversation,
  getConversationForPdfExport,
  getConversationWithMessages,
  getRecentConversationContext,
  listUserConversations,
  sanitizeStoredAttachmentMetadata,
  setMessageFeedback,
  updateConversation,
} from '../src/db/tutor.ts';
import { generateTutorConversationPdfBuffer } from '../src/services/tutorPdfExportService.ts';

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];
const createdProfileUids: string[] = [];

async function runTest(name: string, fn: () => Promise<string>) {
  try {
    const details = await fn();
    results.push({ name, passed: true, details });
    console.log(`PASS: ${name} — ${details}`);
  } catch (err) {
    const details = err instanceof Error ? err.stack || err.message : String(err);
    results.push({ name, passed: false, details });
    console.error(`FAIL: ${name}\n${details}`);
  }
}

async function createEphemeralStudent(prefix: string) {
  const uid = `t7-${prefix}-${crypto.randomUUID().slice(0, 12)}`;
  const email = `${uid}@test.fahamni.local`;
  createdProfileUids.push(uid);
  return getOrCreateUserAccount({
    uid,
    email,
    emailVerified: true,
    displayName: `Tutor Test ${prefix}`,
  });
}

async function main() {
  console.log('=== TASK 07: AI Conversation Persistence & Performance Test Suite ===\n');

  try {
    // 1. Transactional exchange persistence, authoritative COUNT(*) & interrupted exchange rollback
    await runTest('1. Transactional exchange persistence, exact messageCount & interrupted rollback', async () => {
      const student = await createEphemeralStudent('tx');
      const created = await createConversation(student.uid, {
        subjectName: 'Maths (رياضيات)',
        dialect: 'fr',
        tone: 'direct',
        studentShortName: 'Yassine',
      });
      assert.equal(created.conversation.messageCount, 1);

      // Simulate interrupted exchange before commit -> zero partial rows, unchanged messageCount
      const failKey = `tx-fail-${crypto.randomUUID()}`;
      await assert.rejects(
        appendConversationExchange(
          {
            uid: student.uid,
            conversationId: created.conversation.id,
            userText: 'Explain Rolle theorem',
            assistantContent: 'Rolle theorem states...',
            structuredJson: { intro: 'Rolle theorem states...', steps: [] },
            idempotencyKey: failKey,
          },
          {
            beforeCommitHook: async () => {
              throw new Error('SIMULATED_DB_INTERRUPTION');
            },
          }
        )
      );

      const [countAfterFail] = await db
        .select({ total: count() })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, created.conversation.id));
      const [convAfterFail] = await db
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.id, created.conversation.id));

      assert.equal(Number(countAfterFail.total), 1, 'Rollback must leave zero orphan user/assistant messages');
      assert.equal(convAfterFail.messageCount, 1, 'Rollback must keep messageCount unchanged');

      // Retrying with the same idempotencyKey AFTER rollback must succeed cleanly
      const recovered = await appendConversationExchange({
        uid: student.uid,
        conversationId: created.conversation.id,
        userText: 'Explain Rolle theorem',
        assistantContent: 'Rolle theorem states...',
        structuredJson: { intro: 'Rolle theorem states...', steps: [] },
        idempotencyKey: failKey,
      });
      assert.ok(recovered);
      assert.equal(recovered.idempotentReplay, false);
      assert.equal(recovered.conversation.messageCount, 3);

      const [exactAfterCommit] = await db
        .select({ total: count() })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, created.conversation.id));
      assert.equal(Number(exactAfterCommit.total), 3, 'Stored rows must equal authoritative messageCount');

      return 'Interrupted exchange rolled back with 0 partial rows; retry with same key committed cleanly with messageCount=3';
    });

    // 2. Large history pagination (65 messages + 25 conversations) & bounded context loader
    await runTest('2. Large history pagination (65 messages, 25 conversations) & bounded context (6 msgs)', async () => {
      const student = await createEphemeralStudent('large');

      // Create 25 conversations for keyset pagination test
      const createdConvIds: number[] = [];
      for (let i = 0; i < 25; i++) {
        const res = await createConversation(student.uid, {
          title: `Session #${i + 1}`,
          subjectName: i % 2 === 0 ? 'Maths (رياضيات)' : 'Physique-Chimie',
          dialect: 'fr',
        });
        createdConvIds.push(res.conversation.id);
      }

      // Walk all conversation pages (limit=7) -> must cover all 25 with zero duplicates or gaps
      const seenConvIds = new Set<number>();
      let cursor: { updatedAt: string; id: number } | null = null;
      let pagesVisited = 0;
      while (true) {
        const page = await listUserConversations(student.uid, {
          limit: 7,
          cursorUpdatedAt: cursor?.updatedAt ?? null,
          cursorId: cursor?.id ?? null,
        });
        pagesVisited += 1;
        assert.equal(page.pagination.totalCount, 25);
        for (const c of page.conversations) {
          assert.equal(seenConvIds.has(c.id), false, `Duplicate conversation id=${c.id} across pages`);
          seenConvIds.add(c.id);
        }
        if (!page.pagination.hasMore) break;
        assert.ok(page.pagination.nextCursor, 'hasMore=true must supply nextCursor');
        cursor = page.pagination.nextCursor;
        assert.ok(pagesVisited <= 10, 'Pagination loop guard');
      }
      assert.equal(seenConvIds.size, 25, 'Keyset pagination must traverse all 25 conversations');

      // Populate target conversation with 32 exchanges (1 welcome + 64 = 65 messages)
      const targetConvId = createdConvIds[0];
      for (let t = 1; t <= 32; t++) {
        await appendConversationExchange({
          uid: student.uid,
          conversationId: targetConvId,
          userText: `Turn ${t} question`,
          assistantContent: `Turn ${t} answer`,
          structuredJson: null,
          idempotencyKey: `large-t-${t}`,
        });
      }

      // Walk reverse cursor message pages (limit=15) -> must reconstruct all 65 messages in strict chronological order
      const allLoadedMsgIds: number[] = [];
      const seenMsgIds = new Set<number>();
      let beforeId: number | null = null;
      let msgPages = 0;
      while (true) {
        const page = await getConversationWithMessages(student.uid, targetConvId, {
          limit: 15,
          beforeMessageId: beforeId,
        });
        assert.ok(page);
        msgPages += 1;
        assert.equal(page.pagination.totalMessages, 65);
        assert.equal(page.conversation.messageCount, 65);

        // Verify page internal ascending order
        for (let i = 1; i < page.messages.length; i++) {
          assert.ok(
            page.messages[i].id > page.messages[i - 1].id,
            'Messages inside each page must be strictly ascending by ID'
          );
        }
        for (const m of page.messages) {
          assert.equal(seenMsgIds.has(m.id), false, `Duplicate message id=${m.id} across pages`);
          seenMsgIds.add(m.id);
        }
        allLoadedMsgIds.unshift(...page.messages.map((m) => m.id));

        if (!page.pagination.hasMoreOlder) break;
        assert.ok(page.pagination.oldestMessageId, 'hasMoreOlder=true must supply oldestMessageId');
        beforeId = page.pagination.oldestMessageId;
        assert.ok(msgPages <= 10, 'Message pagination loop guard');
      }

      assert.equal(seenMsgIds.size, 65, 'Reverse cursor pagination must cover all 65 messages without gaps');
      for (let i = 1; i < allLoadedMsgIds.length; i++) {
        assert.ok(allLoadedMsgIds[i] > allLoadedMsgIds[i - 1], 'Combined timeline must be strictly chronological');
      }

      // Bounded recent context loader must return strictly the last 6 messages in chronological order
      const recentCtx = await getRecentConversationContext(student.uid, targetConvId, 6);
      assert.equal(recentCtx.length, 6);
      assert.equal(recentCtx[0].text, 'Turn 30 question');
      assert.equal(recentCtx[5].text, 'Turn 32 answer');

      return `25 conversations (${pagesVisited} keyset pages) & 65 messages (${msgPages} cursor pages) traversed gap-free; context bounded to 6 msgs`;
    });

    // 3. Concurrent messages on same conversation (8 parallel exchanges)
    await runTest('3. Concurrent messages (8x parallel exchanges) maintain exact messageCount', async () => {
      const student = await createEphemeralStudent('conc');
      const created = await createConversation(student.uid, { subjectName: 'Physique-Chimie' });

      const parallel = await Promise.all(
        Array.from({ length: 8 }, (_, idx) =>
          appendConversationExchange({
            uid: student.uid,
            conversationId: created.conversation.id,
            userText: `Concurrent question ${idx + 1}`,
            assistantContent: `Concurrent answer ${idx + 1}`,
            structuredJson: null,
            idempotencyKey: `conc-turn-${idx + 1}-${crypto.randomUUID()}`,
          })
        )
      );

      assert.equal(parallel.filter(Boolean).length, 8);

      const [convRow] = await db
        .select()
        .from(aiConversations)
        .where(eq(aiConversations.id, created.conversation.id));
      const [actualRow] = await db
        .select({ total: count() })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, created.conversation.id));

      assert.equal(Number(actualRow.total), 17, '1 welcome + 8*2 = 17 messages');
      assert.equal(convRow.messageCount, 17, 'messageCount must exactly equal COUNT(*) after 8x concurrency');

      return '8x concurrent exchanges committed cleanly with exact messageCount=17 === COUNT(*)';
    });

    // 4. Duplicate submissions / retries with same Idempotency-Key (sequential + parallel burst)
    await runTest('4. Duplicate submissions & parallel retries never create duplicate exchanges', async () => {
      const student = await createEphemeralStudent('idem');
      const created = await createConversation(student.uid, { subjectName: 'Maths (رياضيات)' });

      const dupKey = `retry-burst-${crypto.randomUUID()}`;
      const burst = await Promise.all(
        Array.from({ length: 6 }, () =>
          appendConversationExchange({
            uid: student.uid,
            conversationId: created.conversation.id,
            userText: 'Calculate integral of e^x',
            assistantContent: 'Integral of e^x is e^x + C.',
            structuredJson: { intro: 'Integral of e^x is e^x + C.' },
            idempotencyKey: dupKey,
          })
        )
      );

      const userIds = new Set(burst.map((r) => r?.userMessage.id));
      const assistantIds = new Set(burst.map((r) => r?.assistantMessage.id));
      assert.equal(userIds.size, 1, 'All 6 parallel retries must resolve to the same user message ID');
      assert.equal(assistantIds.size, 1, 'All 6 parallel retries must resolve to the same assistant message ID');
      assert.equal(burst.filter((r) => r?.idempotentReplay === false).length, 1);
      assert.equal(burst.filter((r) => r?.idempotentReplay === true).length, 5);

      // Sequential retry also replays without adding messages
      const seqRetry = await appendConversationExchange({
        uid: student.uid,
        conversationId: created.conversation.id,
        userText: 'Calculate integral of e^x',
        assistantContent: 'Integral of e^x is e^x + C.',
        structuredJson: { intro: 'Integral of e^x is e^x + C.' },
        idempotencyKey: dupKey,
      });
      assert.ok(seqRetry && seqRetry.idempotentReplay === true);

      const [actualRow] = await db
        .select({ total: count() })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, created.conversation.id));
      assert.equal(Number(actualRow.total), 3, 'Welcome + 1 user + 1 assistant = 3 messages total');

      return '6x parallel burst + sequential retry produced strictly 1 exchange (3 total msgs)';
    });

    // 5. Unauthorized conversation IDs & message feedback blocked and audited across all operations
    await runTest('5. Unauthorized conversation IDs blocked & audited across all 7 operations', async () => {
      const owner = await createEphemeralStudent('own');
      const attacker = await createEphemeralStudent('atk');

      const created = await createConversation(owner.uid, { title: 'Private Session' });
      const appended = await appendConversationExchange({
        uid: owner.uid,
        conversationId: created.conversation.id,
        userText: 'Private question',
        assistantContent: 'Private answer',
        structuredJson: null,
        idempotencyKey: `own-msg-${crypto.randomUUID()}`,
      });
      assert.ok(appended);

      const convId = created.conversation.id;
      const msgId = appended.assistantMessage.id;

      // 1) Read messages
      assert.equal(await getConversationWithMessages(attacker.uid, convId), null);
      // 2) Export PDF loader
      assert.equal(await getConversationForPdfExport(attacker.uid, convId), null);
      // 3) Update conversation
      assert.equal(await updateConversation(attacker.uid, convId, { title: 'Hacked' }), null);
      // 4) Delete conversation
      assert.equal(await deleteConversation(attacker.uid, convId), false);
      // 5) Pre-Gemini assertConversationWritable
      await assert.rejects(
        assertConversationWritable(attacker.uid, convId),
        (err: unknown) => err instanceof TutorPersistenceError && err.statusCode === 404
      );
      // 6) Append exchange
      assert.equal(
        await appendConversationExchange({
          uid: attacker.uid,
          conversationId: convId,
          userText: 'Injected',
          assistantContent: 'Injected',
          structuredJson: null,
        }),
        null
      );
      // 7) Set message feedback
      assert.equal(await setMessageFeedback(attacker.uid, msgId, -1), null);

      // Verify owner's conversation & message are untouched
      const ownerView = await getConversationWithMessages(owner.uid, convId);
      assert.ok(ownerView);
      assert.equal(ownerView.conversation.title, 'Private Session');
      assert.equal(ownerView.messages.length, 3);
      assert.equal(ownerView.messages[2].feedbackRating, null);

      // Verify all 7 unauthorized attempts recorded UNAUTHORIZED_CONVERSATION_ACCESS audit entries
      const audits = await db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.actorUid, attacker.uid),
            eq(auditLogs.action, 'UNAUTHORIZED_CONVERSATION_ACCESS')
          )
        );
      assert.equal(audits.length, 7, `Expected 7 UNAUTHORIZED_CONVERSATION_ACCESS audits, got ${audits.length}`);

      return 'All 7 cross-user operations blocked with 7 UNAUTHORIZED_CONVERSATION_ACCESS audit records; owner data untouched';
    });

    // 6. Conversation cap, message cap & payload size limits
    await runTest('6. Per-user conversation cap, per-conversation message cap & payload limits enforced', async () => {
      const student = await createEphemeralStudent('limits');

      // 6a. Concurrent conversation creation against maxConversationsOverride=3 -> strictly 3 created
      const createAttempts = await Promise.allSettled(
        Array.from({ length: 6 }, (_, i) =>
          createConversation(
            student.uid,
            { title: `Cap Conv ${i + 1}` },
            { maxConversationsOverride: 3 }
          )
        )
      );
      const fulfilled = createAttempts.filter((r) => r.status === 'fulfilled');
      const rejected = createAttempts.filter((r) => r.status === 'rejected');
      assert.equal(fulfilled.length, 3, 'Strictly 3 conversations allowed when cap=3 under 6x concurrency');
      assert.equal(rejected.length, 3);

      const firstConvId = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof createConversation>>>).value.conversation.id;

      // 6b. Message cap (maxMessagesOverride=5: 1 welcome + 2 exchanges = 5, 3rd exchange rejected)
      await appendConversationExchange(
        {
          uid: student.uid,
          conversationId: firstConvId,
          userText: 'Msg 1',
          assistantContent: 'Ans 1',
          structuredJson: null,
        },
        { maxMessagesOverride: 5 }
      );
      await appendConversationExchange(
        {
          uid: student.uid,
          conversationId: firstConvId,
          userText: 'Msg 2',
          assistantContent: 'Ans 2',
          structuredJson: null,
        },
        { maxMessagesOverride: 5 }
      );

      await assert.rejects(
        assertConversationWritable(student.uid, firstConvId, { maxMessagesOverride: 5 }),
        (err: unknown) => err instanceof TutorPersistenceError && err.code === 'CONVERSATION_MESSAGE_LIMIT_REACHED'
      );
      await assert.rejects(
        appendConversationExchange(
          {
            uid: student.uid,
            conversationId: firstConvId,
            userText: 'Msg 3',
            assistantContent: 'Ans 3',
            structuredJson: null,
          },
          { maxMessagesOverride: 5 }
        ),
        (err: unknown) => err instanceof TutorPersistenceError && err.code === 'CONVERSATION_MESSAGE_LIMIT_REACHED'
      );

      // 6c. Oversized user text & oversized structuredJson rejected with 400 MESSAGE_PAYLOAD_TOO_LARGE
      await assert.rejects(
        appendConversationExchange({
          uid: student.uid,
          conversationId: firstConvId,
          userText: 'x'.repeat(MAX_USER_MESSAGE_CHARS + 10),
          assistantContent: 'ok',
          structuredJson: null,
        }),
        (err: unknown) => err instanceof TutorPersistenceError && err.code === 'MESSAGE_PAYLOAD_TOO_LARGE'
      );
      await assert.rejects(
        appendConversationExchange({
          uid: student.uid,
          conversationId: firstConvId,
          userText: 'Short',
          assistantContent: 'ok',
          structuredJson: { huge: 'a'.repeat(70_000) },
        }),
        (err: unknown) => err instanceof TutorPersistenceError && err.code === 'MESSAGE_PAYLOAD_TOO_LARGE'
      );

      return 'Concurrent conversation cap (3/6), message cap (5), and oversized text/structuredJson rejections verified';
    });

    // 7. Attachment metadata privacy sanitization, PDF export & thumbs-up/down feedback preserved
    await runTest('7. Attachment metadata privacy, PDF export & thumbs-up/down feedback preserved', async () => {
      // 7a. Attachment privacy sanitizer tests
      const winPath = sanitizeStoredAttachmentMetadata(
        'C:\\Users\\amina.benali\\Desktop\\student.email@gmail.com_0551234567_exam.pdf',
        'application/pdf'
      );
      assert.equal(winPath.attachmentMimeType, 'application/pdf');
      assert.ok(winPath.attachmentName && !winPath.attachmentName.includes('Users'));
      assert.ok(!winPath.attachmentName.includes('@'));
      assert.ok(!winPath.attachmentName.includes('0551234567'));

      const badMime = sanitizeStoredAttachmentMetadata('shell.sh', 'application/x-sh');
      assert.equal(badMime.attachmentName, null);
      assert.equal(badMime.attachmentMimeType, null);

      const base64AsName = sanitizeStoredAttachmentMetadata(
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
        'image/png'
      );
      assert.equal(base64AsName.attachmentName, 'exercise-image.jpg');
      assert.equal(base64AsName.attachmentMimeType, 'image/png');

      // 7b. Persisting exchange scrubs Base64 from lastMessagePreview & sanitizes attachment metadata
      const student = await createEphemeralStudent('privacy-export');
      const created = await createConversation(student.uid, {
        title: 'Révision Exponentielle',
        subjectName: 'Maths (رياضيات)',
        dialect: 'fr',
      });

      const appended = await appendConversationExchange({
        uid: student.uid,
        conversationId: created.conversation.id,
        userText: 'Résous data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk s’il te plaît',
        attachmentName: '/Users/secret/john@example.com-sujet.pdf',
        attachmentMimeType: 'application/pdf',
        assistantContent: 'Voici la résolution étape par étape.',
        structuredJson: {
          intro: 'Voici la résolution étape par étape.',
          expressionLatex: 'f(x) = e^x',
          steps: [{ title: 'Étape 1', badge: 'Dérivée', explanation: "f'(x) = e^x", formula: "f'(x)=e^x" }],
          geometricNote: 'Courbe croissante.',
          trapWarning: 'Ne pas oublier e^0 = 1.',
          followUpPrompt: 'Veux-tu calculer la limite en -∞ ?',
        },
        idempotencyKey: `priv-${crypto.randomUUID()}`,
      });
      assert.ok(appended);
      assert.equal(appended.conversation.lastMessagePreview.includes('iVBORw0KGgo'), false);
      assert.equal(appended.userMessage.attachmentName?.includes('secret'), false);
      assert.equal(appended.userMessage.attachmentName?.includes('@'), false);

      // 7c. Message feedback (thumbs up -> thumbs down -> clear) works end-to-end
      const up = await setMessageFeedback(student.uid, appended.assistantMessage.id, 1);
      assert.equal(up?.feedbackRating, 1);
      const down = await setMessageFeedback(student.uid, appended.assistantMessage.id, -1);
      assert.equal(down?.feedbackRating, -1);
      const cleared = await setMessageFeedback(student.uid, appended.assistantMessage.id, null);
      assert.equal(cleared?.feedbackRating, null);

      // 7d. PDF export produces valid %PDF- binary buffer
      const exportData = await getConversationForPdfExport(student.uid, created.conversation.id);
      assert.ok(exportData && exportData.messages.length === 3);
      const pdfBuf = await generateTutorConversationPdfBuffer({
        account: student,
        conversation: exportData.conversation,
        messages: exportData.messages,
      });
      assert.ok(Buffer.isBuffer(pdfBuf) && pdfBuf.length > 500, 'PDF buffer must be non-empty');
      assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-', 'Exported file must have valid %PDF- header');

      return `Attachment metadata/preview scrubbed, feedback (+1/-1/null) verified & PDF export generated (${pdfBuf.length} bytes)`;
    });
  } finally {
    try {
      if (createdProfileUids.length > 0) {
        await db.delete(auditLogs).where(inArray(auditLogs.actorUid, createdProfileUids));
        const convs = await db
          .select({ id: aiConversations.id })
          .from(aiConversations)
          .where(inArray(aiConversations.profileUid, createdProfileUids));
        if (convs.length > 0) {
          await db
            .delete(aiMessages)
            .where(inArray(aiMessages.conversationId, convs.map((c) => c.id)));
        }
        await db.delete(aiConversations).where(inArray(aiConversations.profileUid, createdProfileUids));
        await db.delete(profiles).where(inArray(profiles.uid, createdProfileUids));
      }
    } catch (cleanupErr) {
      console.error('Cleanup warning:', cleanupErr);
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  console.log(`\n=== SUMMARY: ${passedCount}/${results.length} passed ===`);
  if (passedCount !== results.length) {
    process.exit(1);
  }
  await db.execute(sql`SELECT 1`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});
