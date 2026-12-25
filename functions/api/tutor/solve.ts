import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { aiConversations, aiMessages, aiDailyQuotaBuckets } from '../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';
import { z } from 'zod';

const DAILY_LIMIT = 12;
const MAX_RESPONSE_BYTES = 20000;
const REQUEST_TIMEOUT_MS = 30000;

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

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const body = await parseJsonBody<{
      conversationId?: number;
      message?: string;
      subject?: string;
      dialect?: string;
      tone?: string;
    }>(context.request);

    const conversationId = Number(body.conversationId);
    const message = String(body.message || '').trim();
    if (!Number.isInteger(conversationId) || conversationId <= 0) {
      return errorResponse('Invalid conversation ID.', 400, 'AI_INVALID_REQUEST');
    }
    if (!message) {
      return errorResponse('Message is required.', 400, 'AI_INVALID_REQUEST');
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

    // Quota check
    const today = new Date().toISOString().slice(0, 10);
    const [bucket] = await db
      .select()
      .from(aiDailyQuotaBuckets)
      .where(and(eq(aiDailyQuotaBuckets.profileUid, token.uid), eq(aiDailyQuotaBuckets.quotaDateUtc, today)))
      .limit(1);

    const consumed = bucket?.consumedUnits ?? 0;
    const reserved = bucket?.reservedUnits ?? 0;
    const limit = bucket?.effectiveLimit ?? DAILY_LIMIT;
    if (consumed + reserved >= limit) {
      return errorResponse('Daily AI quota exhausted.', 429, 'AI_QUOTA_EXHAUSTED');
    }

    const model = String(context.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim();
    const supported = new Set(['gemini-4-hydrogen']);
    if (!supported.has(model)) {
      return errorResponse('Unsupported model.', 400, 'AI_MODEL_UNSUPPORTED');
    }

    const dialect =
      body.dialect === 'fr'
        ? 'Respond in clear academic French.'
        : body.dialect === 'en'
          ? 'Respond in clear English.'
          : 'Respond primarily in Algerian pedagogical Arabic with clear French mathematical terminology.';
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
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }]}],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.4,
            },
          }),
          signal: controller.signal,
        }
      );
    } catch (e: any) {
      clearTimeout(timer);
      return errorResponse('AI request timed out or failed.', 504, 'AI_TIMEOUT');
    }
    clearTimeout(timer);

    if (!upstream.ok) {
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
      return errorResponse('The AI provider returned an empty response.', 502, 'AI_PROVIDER_ERROR');
    }
    if (rawText.length > MAX_RESPONSE_BYTES) {
      return errorResponse('AI response too large.', 502, 'AI_RESPONSE_TOO_LARGE');
    }

    let structuredJson: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawText);
      const validated = structuredSchema.parse(parsed);
      structuredJson = validated as unknown as Record<string, unknown>;
    } catch {
      return errorResponse('Invalid AI response format.', 502, 'AI_INVALID_RESPONSE');
    }

    const intro = String(structuredJson.intro);

    const [userMessage] = await db
      .insert(aiMessages)
      .values({
        conversationId,
        role: 'user',
        content: message,
        structuredJson: null,
        isAiGenerated: false,
      })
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
      .set({
        messageCount: (conversation.messageCount || 0) + 2,
        lastMessagePreview: intro.slice(0, 60),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(aiConversations.id, conversationId));

    // Update quota consumed
    if (bucket) {
      await db
        .update(aiDailyQuotaBuckets)
        .set({ consumedUnits: consumed + 1, reservedUnits: Math.max(0, reserved - 1) })
        .where(eq(aiDailyQuotaBuckets.id, bucket.id));
    } else {
      await db.insert(aiDailyQuotaBuckets).values({
        profileUid: token.uid,
        quotaDateUtc: today,
        consumedUnits: 1,
        reservedUnits: 0,
        effectiveLimit: DAILY_LIMIT,
      });
    }

    const usedToday = consumed + 1;
    return jsonResponse({
      userMessage,
      assistantMessage,
      usage: {
        usedToday,
        dailyLimit: limit,
        remaining: Math.max(0, limit - usedToday),
        isUnlimited: false,
      },
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
