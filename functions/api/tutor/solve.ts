import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { aiConversations, aiMessages } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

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

    const model = String(context.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim();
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

    const upstream = await fetch(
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
      }
    );

    if (!upstream.ok) {
      let providerMessage = '';
      let providerStatus = '';
      try {
        const errorPayload = await upstream.json() as {
          error?: { message?: string; status?: string };
        };
        providerStatus = errorPayload.error?.status || '';
        providerMessage = `${errorPayload.error?.status || ''} ${errorPayload.error?.message || ''}`.toLowerCase();
      } catch {
        providerMessage = '';
      }

      if (
        upstream.status === 401 ||
        providerMessage.includes('api key not valid') ||
        providerMessage.includes('api_key_invalid') ||
        providerMessage.includes('api key is invalid')
      ) {
        return errorResponse(
          'Gemini rejected the configured API key. Set GEMINI_API_KEY to a Google AI Studio Gemini API key in the Cloudflare Pages production environment.',
          502,
          'AI_API_KEY_INVALID'
        );
      }

      if (
        providerMessage.includes('model not found') ||
        providerMessage.includes('is not supported') ||
        providerMessage.includes('not supported for generatecontent')
      ) {
        return errorResponse(
          `Gemini model "${model}" is unavailable for this API key. Check GEMINI_MODEL in the Cloudflare Pages production environment.`,
          502,
          'AI_MODEL_UNAVAILABLE'
        );
      }

      return errorResponse(
        upstream.status === 429
          ? 'Gemini quota or rate limit reached. Check the Google AI Studio project quota and billing, then retry.'
          : upstream.status === 403
            ? 'Gemini denied this API key. Check the key restrictions and Google AI Studio project access.'
            : `Gemini rejected the request (HTTP ${upstream.status}${providerStatus ? `, ${providerStatus}` : ''}). Check the model and API key permissions.`,
        upstream.status === 429 ? 429 : 502,
        upstream.status === 429
          ? 'AI_RATE_LIMIT'
          : upstream.status === 403
            ? 'AI_PERMISSION_DENIED'
            : 'AI_PROVIDER_ERROR'
      );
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

    let structuredJson: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      if (typeof parsed === 'object' && parsed !== null) structuredJson = parsed;
    } catch {
      structuredJson = null;
    }

    const intro =
      structuredJson && typeof structuredJson.intro === 'string'
        ? structuredJson.intro
        : rawText;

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

    return jsonResponse({
      userMessage,
      assistantMessage,
      usage: {
        usedToday: 0,
        dailyLimit: 12,
        remaining: 12,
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
