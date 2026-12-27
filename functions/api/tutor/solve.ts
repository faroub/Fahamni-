import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { aiConversations, aiMessages, aiDailyQuotaBuckets, aiUsageLedger, aiQuotaOverrides } from '../../../src/db/schema.d1.ts';
import { eq, and, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getGeminiModel } from '../_aiConfig.ts';

const DEFAULT_DAILY_LIMIT = 12;
const MAX_RESPONSE_BYTES = 20000;
const REQUEST_TIMEOUT_MS = 30000;
const RESERVATION_TTL_MS = 60000;

const structuredSchema = z.object({
  intro: z.string(),
  expressionLatex: z.string().optional().default(''),
  steps: z.array(z.object({
    title: z.string(),
    badge: z.string().optional().default(''),
    explanation: z.string(),
    formulaLatex: z.string().optional().default(''),
  })).default([]),
  geometricNote: z.string().optional().default(''),
  trapWarning: z.string().optional().default(''),
  followUpPrompt: z.string().optional().default(''),
});

type QuotaContext = {
  uid: string;
  date: string;
  limit: number;
  unlimited: boolean;
  bucketId: number;
};

async function getEffectiveQuota(db: any, uid: string): Promise<{ limit: number; unlimited: boolean }> {
  const [override] = await db
    .select()
    .from(aiQuotaOverrides)
    .where(eq(aiQuotaOverrides.profileUid, uid))
    .limit(1);
  if (override) {
    const expired = override.expiresAt && new Date(override.expiresAt).getTime() < Date.now();
    if (!expired) {
      if (override.isUnlimited) return { limit: Number.MAX_SAFE_INTEGER, unlimited: true };
      if (override.overrideDailyLimit) return { limit: override.overrideDailyLimit, unlimited: false };
    }
  }
  return { limit: DEFAULT_DAILY_LIMIT, unlimited: false };
}

async function syncQuotaReservations(db: any, uid: string, date: string): Promise<void> {
  const now = new Date().toISOString();
  await db
    .update(aiUsageLedger)
    .set({ status: 'EXPIRED', finalizedAt: now })
    .where(and(eq(aiUsageLedger.profileUid, uid), eq(aiUsageLedger.quotaDateUtc, date), eq(aiUsageLedger.status, 'RESERVED'), sql`ai_usage_ledger.expires_at < ${now}`));

  const reserved = await db
    .select({ count: sql<number>`count(*)` })
    .from(aiUsageLedger)
    .where(and(eq(aiUsageLedger.profileUid, uid), eq(aiUsageLedger.quotaDateUtc, date), eq(aiUsageLedger.status, 'RESERVED')));

  const reservedCount = Number(reserved[0]?.count ?? 0);
  await db
    .insert(aiDailyQuotaBuckets)
    .values({ profileUid: uid, quotaDateUtc: date, effectiveLimit: 0, reservedUnits: reservedCount })
    .onConflictDoUpdate({
      target: [aiDailyQuotaBuckets.profileUid, aiDailyQuotaBuckets.quotaDateUtc],
      set: { reservedUnits: reservedCount },
    });
}

async function reserveQuota(
  db: any,
  env: any,
  uid: string,
  date: string,
  limit: number,
  unlimited: boolean,
  reservationToken: string,
  idempotencyKey: string | null,
  endpoint: string,
  planTier: string,
  tokenEstimate: number
): Promise<{ ok: true; bucketId: number } | { ok: false }> {
  if (unlimited) {
    const [bucket] = await db
      .select({ id: aiDailyQuotaBuckets.id })
      .from(aiDailyQuotaBuckets)
      .where(and(eq(aiDailyQuotaBuckets.profileUid, uid), eq(aiDailyQuotaBuckets.quotaDateUtc, date)))
      .limit(1);
    return { ok: true, bucketId: bucket?.id ?? -1 };
  }

  await syncQuotaReservations(db, uid, date);

  await db
    .insert(aiDailyQuotaBuckets)
    .values({ profileUid: uid, quotaDateUtc: date, effectiveLimit: limit })
    .onConflictDoUpdate({
      target: [aiDailyQuotaBuckets.profileUid, aiDailyQuotaBuckets.quotaDateUtc],
      set: { effectiveLimit: limit },
    });

  const bucket = await db
    .select({ id: aiDailyQuotaBuckets.id })
    .from(aiDailyQuotaBuckets)
    .where(and(eq(aiDailyQuotaBuckets.profileUid, uid), eq(aiDailyQuotaBuckets.quotaDateUtc, date)))
    .limit(1);
  if (!bucket) return { ok: false };

  // Atomic conditional increment: reserves only if there is headroom.
  const stmt = env.DB.prepare(
    `UPDATE ai_daily_quota_buckets
       SET reserved_units = reserved_units + 1, updated_at = ?
     WHERE profile_uid = ? AND quota_date_utc = ?
       AND consumed_units + reserved_units < effective_limit
     RETURNING id`
  ).bind(new Date().toISOString(), uid, date);

  const [reservedRow] = await env.DB.batch([stmt]);
  if (!reservedRow || reservedRow.results.length === 0) {
    return { ok: false };
  }

  await db
    .insert(aiUsageLedger)
    .values({
      reservationToken,
      profileUid: uid,
      quotaDateUtc: date,
      endpoint,
      idempotencyKey,
      units: 1,
      planTier,
      dailyLimitSnapshot: limit,
      status: 'RESERVED',
      tokenEstimate,
      expiresAt: new Date(Date.now() + RESERVATION_TTL_MS).toISOString(),
      metadataJson: {},
    });

  return { ok: true, bucketId: bucket.id };
}

async function finalizeConsumption(db: any, uid: string, date: string, token: string): Promise<void> {
  await db
    .update(aiUsageLedger)
    .set({ status: 'CONSUMED', finalizedAt: new Date().toISOString() })
    .where(eq(aiUsageLedger.reservationToken, token));

  const ledger = await db
    .select({ units: aiUsageLedger.units })
    .from(aiUsageLedger)
    .where(eq(aiUsageLedger.reservationToken, token))
    .limit(1);
  const units = Number(ledger[0]?.units ?? 1);

  await db
    .update(aiDailyQuotaBuckets)
    .set({
      reservedUnits: sql`CASE WHEN reserved_units > ${units} THEN reserved_units - ${units} ELSE 0 END`,
      consumedUnits: sql`consumed_units + ${units}`,
    })
    .where(and(eq(aiDailyQuotaBuckets.profileUid, uid), eq(aiDailyQuotaBuckets.quotaDateUtc, date)));
}

async function releaseReservation(db: any, uid: string, date: string, token: string): Promise<void> {
  await db
    .update(aiUsageLedger)
    .set({ status: 'RELEASED', finalizedAt: new Date().toISOString() })
    .where(eq(aiUsageLedger.reservationToken, token));

  await db
    .update(aiDailyQuotaBuckets)
    .set({ reservedUnits: sql`CASE WHEN reserved_units > 1 THEN reserved_units - 1 ELSE 0 END` })
    .where(and(eq(aiDailyQuotaBuckets.profileUid, uid), eq(aiDailyQuotaBuckets.quotaDateUtc, date)));
}

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const body = await parseJsonBody<{
      conversationId?: number;
      message?: string;
      subject?: string;
      dialect?: string;
      tone?: string;
      idempotencyKey?: string;
    }>(context.request);

    const conversationId = Number(body.conversationId);
    const message = String(body.message || '').trim();
    if (!Number.isInteger(conversationId) || conversationId <= 0) {
      return errorResponse('Invalid conversation ID.', 400, 'AI_INVALID_REQUEST');
    }
    if (!message) {
      return errorResponse('Message is required.', 400, 'AI_INVALID_REQUEST');
    }
    if (message.length > 12000) {
      return errorResponse('Message too long (max 12000 chars).', 413, 'AI_MESSAGE_TOO_LONG');
    }

    const db = await createD1Db(context.env);
    const [conversation] = await db
      .select()
      .from(aiConversations)
      .where(eq(aiConversations.id, conversationId))
      .limit(1);

    if (!conversation) {
      return errorResponse('Conversation not found.', 404, 'CONVERSATION_NOT_FOUND');
    }
    if (conversation.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    const apiKey = String(context.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return errorResponse('Gemini API key is not configured.', 503, 'AI_NOT_CONFIGURED');
    }

    const model = getGeminiModel(context.env);
    const supported = new Set([getGeminiModel({})]);
    if (!supported.has(model)) {
      return errorResponse('Unsupported model.', 400, 'AI_MODEL_UNSUPPORTED');
    }

    const idempotencyKey = body.idempotencyKey || context.request.headers.get('idempotency-key') || null;
    if (idempotencyKey) {
      const existing = await db
        .select()
        .from(aiUsageLedger)
        .where(and(
          eq(aiUsageLedger.profileUid, token.uid),
          eq(aiUsageLedger.endpoint, 'tutor/solve'),
          eq(aiUsageLedger.idempotencyKey, idempotencyKey)
        ))
        .limit(1);
      if (existing[0] && existing[0].status === 'CONSUMED') {
        return jsonResponse({ idempotentReplay: true, reservationToken: existing[0].reservationToken });
      }
    }

    const { limit, unlimited } = await getEffectiveQuota(db, token.uid);
    const date = new Date().toISOString().slice(0, 10);
    const reservationToken = crypto.randomUUID();
    const reserved = await reserveQuota(db, context.env, token.uid, date, limit, unlimited, reservationToken, idempotencyKey, 'tutor/solve', 'FREE', Math.ceil(message.length / 4));
    if (!reserved.ok) {
      return errorResponse('Daily AI quota exhausted.', 429, 'AI_QUOTA_EXHAUSTED');
    }

    try {
      const dialect =
        body.dialect === 'fr'
          ? 'Respond in clear academic French.'
          : body.dialect === 'en'
            ? 'Respond in clear English.'
            : 'Respond primarily in Algerian pedagogical Arabic with clear French mathematical terminology.';
      // UNTRUSTED INPUT: the student's text is user-controlled. The tutor may only output the JSON shape below; output is zod-validated.
      const prompt = `You are FAHAMNI, an AI-only Algerian academic tutor.
Subject: ${String(body.subject || conversation.subjectName).slice(0, 200)}
${dialect}
Teach step by step, verify understanding, and format math with $...$.
Return only valid JSON with this shape:
{"intro":"...","expressionLatex":"","steps":[{"title":"...","badge":"...","explanation":"...","formulaLatex":""}],"geometricNote":"...","trapWarning":"...","followUpPrompt":"..."}
Student question: ${message.slice(0, 12000)}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

      let upstream: Response;
      try {
        upstream = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: prompt }]}],
              generationConfig: { responseMimeType: 'application/json', temperature: 0.4 },
            }),
            signal: controller.signal,
          }
        );
      } catch {
        clearTimeout(timer);
        await releaseReservation(db, token.uid, date, reservationToken);
        return errorResponse('AI request timed out or failed.', 504, 'AI_TIMEOUT');
      }
      clearTimeout(timer);

      if (!upstream.ok) {
        await releaseReservation(db, token.uid, date, reservationToken);
        return errorResponse('AI provider error.', upstream.status === 429 ? 429 : 502, 'AI_PROVIDER_ERROR');
      }

      const payload = await upstream.json() as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const rawText = payload.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || '')
        .join('')
        .trim();
      if (!rawText) {
        await releaseReservation(db, token.uid, date, reservationToken);
        return errorResponse('The AI provider returned an empty response.', 502, 'AI_PROVIDER_ERROR');
      }
      if (rawText.length > MAX_RESPONSE_BYTES) {
        await releaseReservation(db, token.uid, date, reservationToken);
        return errorResponse('AI response too large.', 502, 'AI_RESPONSE_TOO_LARGE');
      }

      let structuredJson: Record<string, unknown>;
      try {
        const parsed = JSON.parse(rawText);
        const validated = structuredSchema.parse(parsed);
        structuredJson = validated as unknown as Record<string, unknown>;
      } catch {
        await releaseReservation(db, token.uid, date, reservationToken);
        return errorResponse('Invalid AI response format.', 502, 'AI_INVALID_RESPONSE');
      }

      const intro = String(structuredJson.intro);

      const [userMessage] = await db
        .insert(aiMessages)
        .values({ conversationId, role: 'user', content: message, structuredJson: null, isAiGenerated: false })
        .returning();

      const [assistantMessage] = await db
        .insert(aiMessages)
        .values({
          conversationId,
          role: 'assistant',
          content: intro,
          structuredJson,
          isAiGenerated: true,
          tokenEstimate: Math.ceil((message.length + rawText.length) / 4),
        })
        .returning();

      await db
        .update(aiConversations)
        .set({ messageCount: (conversation.messageCount || 0) + 2, lastMessagePreview: intro.slice(0, 60), updatedAt: new Date().toISOString() })
        .where(eq(aiConversations.id, conversationId));

      await finalizeConsumption(db, token.uid, date, reservationToken);

      const [bucket] = await db
        .select({ consumedUnits: aiDailyQuotaBuckets.consumedUnits, effectiveLimit: aiDailyQuotaBuckets.effectiveLimit })
        .from(aiDailyQuotaBuckets)
        .where(and(eq(aiDailyQuotaBuckets.profileUid, token.uid), eq(aiDailyQuotaBuckets.quotaDateUtc, date)))
        .limit(1);

      const usedToday = bucket?.consumedUnits ?? 1;
      const dailyLimit = unlimited ? Number.MAX_SAFE_INTEGER : (bucket?.effectiveLimit ?? limit);
      return jsonResponse({
        userMessage,
        assistantMessage,
        usage: {
          usedToday,
          dailyLimit,
          remaining: Math.max(0, dailyLimit - usedToday),
          isUnlimited: unlimited,
        },
      });
    } catch {
      await releaseReservation(db, token.uid, date, reservationToken);
      throw new Error('Internal server error.');
    }
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
