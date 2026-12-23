import { ThinkingLevel, Type } from '@google/genai';
import type express from 'express';
import type { z } from 'zod';
import {
  appendConversationExchange,
  assertConversationWritable,
  getRecentConversationContext,
} from '../db/tutor.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import { executeWithAiQuota } from '../services/aiQuotaService.ts';
import {
  AI_TUTOR_SOLVE_BODY_LIMIT_BYTES,
  ALLOWED_TUTOR_ATTACHMENT_MIMES,
  assertNoPromptInjection,
  buildHardenedSystemInstruction,
  createPromptBoundaryNonce,
  defaultGeminiConcurrencyLimiter,
  enforceAiBodySizeLimit,
  enforceAiRateLimits,
  extractClientIp,
  GEMINI_TIMEOUT_MULTIMODAL_MS,
  GEMINI_TIMEOUT_TEXT_MS,
  parseAndValidateAiJson,
  recordAiSecurityEvent,
  sanitizeUntrustedPromptText,
  tutorSolveOutputSchema,
  tutorSolveRequestSchema,
  validateAndDecodeAttachment,
  validateRequestPayload,
  wrapUntrustedContent,
} from '../services/aiSecurityService.ts';
import {
  createRequestAbortSignal,
  extractAiIdempotencyKey,
  handleAiRouteError,
  MODEL_NAME,
  setAiRateLimitHeaders,
} from './aiRouteHelpers.ts';
import type { PersistedTutorExchange, RouteDependencies } from './tutorAndPracticeRoutes.ts';

export function registerTutorSolveRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'resolveAiClient'>
): void {
  const { requireAuth, resolveAiClient } = deps;

  app.post(
    '/api/tutor/solve',
    requireAuth,
    enforceAiBodySizeLimit(AI_TUTOR_SOLVE_BODY_LIMIT_BYTES, '/api/tutor/solve'),
    async (req: AuthRequest, res) => {
      const endpoint = '/api/tutor/solve' as const;
      try {
        const rl = await enforceAiRateLimits({
          uid: req.account!.uid,
          ip: extractClientIp(req),
          endpoint,
        });
        setAiRateLimitHeaders(res, rl);

        const validated = validateRequestPayload(tutorSolveRequestSchema, req.body ?? {});
        if (!validated.ok) {
          const err = validated as { ok: false; message: string; unrecognizedKeys: string[]; issuePath: string };
          void recordAiSecurityEvent({
            actorUid: req.account!.uid,
            action: 'AI_VALIDATION_REJECTED',
            endpoint,
            ip: extractClientIp(req),
            reason: err.message,
            metadata: {
              issuePath: err.issuePath,
              unrecognizedKeys: err.unrecognizedKeys,
            },
          });
          return res.status(400).json({ error: err.message, code: 'AI_INVALID_REQUEST' });
        }

        const {
          conversationId,
          message,
          subject,
          dialect,
          tone,
          history,
          imageBase64,
          imageMimeType,
          attachmentBase64,
          attachmentMimeType,
          attachmentName,
          examContext,
        } = validated.data;

        let effectiveHistory = history;
        if (conversationId) {
          await assertConversationWritable(req.account!.uid, conversationId);
          const recentServerContext = await getRecentConversationContext(
            req.account!.uid,
            conversationId,
            6
          );
          if (recentServerContext.length > 0) {
            effectiveHistory = recentServerContext;
          }
        }

        const cleanMessage = sanitizeUntrustedPromptText(message);
        const cleanSubject = sanitizeUntrustedPromptText(subject);
        const cleanExamContext = examContext ? sanitizeUntrustedPromptText(examContext) : '';

        assertNoPromptInjection([
          { label: 'message', value: cleanMessage },
          { label: 'subject', value: cleanSubject },
          { label: 'examContext', value: cleanExamContext },
          ...effectiveHistory.map((h, idx) => ({ label: `history[${idx}]`, value: h.text })),
        ]);

        const rawAttachment =
          attachmentBase64 && attachmentBase64.trim()
            ? attachmentBase64
            : imageBase64 && imageBase64.trim()
              ? imageBase64
              : null;
        const declaredMime =
          attachmentBase64 && attachmentBase64.trim() ? attachmentMimeType : imageMimeType;

        const parts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];
        let validatedAttachment: ReturnType<typeof validateAndDecodeAttachment> | null = null;

        if (rawAttachment) {
          validatedAttachment = validateAndDecodeAttachment({
            rawData: rawAttachment,
            declaredMime,
            fileName: attachmentName,
            allowedMimes: ALLOWED_TUTOR_ATTACHMENT_MIMES,
          });
          parts.push({
            inlineData: {
              mimeType: validatedAttachment.canonicalMimeType,
              data: validatedAttachment.base64Data,
            },
          });
        }

        const studentLevel = req.account?.studentProfile.educationLevel ?? 'BAC';
        const studentBranch = req.account?.studentProfile.branch ?? 'Sciences Expérimentales';
        const targetGrade = req.account?.studentProfile.targetGrade ?? 16;

        const dialectInstruction =
          dialect === 'ar'
            ? 'Respond primarily in Algerian pedagogical Arabic (blend of clear Fusha and warm Algerian Darija terms where helpful) alongside standard French mathematical symbols/LaTeX used in Algeria.'
            : dialect === 'fr'
              ? 'Respond in crisp academic French matching the Algerian Ministry (ONEC) official correction standard, keeping Arabic subject tags when useful.'
              : 'Respond in clear English STEM terminology while explicitly referencing Algerian ONEC methodology.';

        const toneInstruction =
          tone === 'socratic'
            ? 'Adopt a Socratic coaching tone: guide the student step by step, ask probing verification checkpoints, and explain why each theorem applies rather than just giving answers.'
            : tone === 'darija'
              ? 'Adopt a warm Algerian Darija + French STEM coaching style focused on building deep understanding.'
              : 'Adopt a structured, pedagogical, high-precision ONEC official mark-scheme teaching style.';

        const nonce = createPromptBoundaryNonce();
        const baseSystemInstruction = `You are FAHAMNI (فهمني), an AI-only Algerian academic tutor compliant with the Algerian Ministry of National Education (ONEC) and MESRS university standards.
Student context: Level ${studentLevel} — Branch ${studentBranch} — Target grade ${targetGrade}/20.
Subject focus: ${cleanSubject}.
${dialectInstruction}
${toneInstruction}
Teach clearly rather than just dumping answers. If a handwritten photo or PDF is attached, transcribe the key exercise faithfully first, then teach step-by-step. Always format inline math formulas in prose with $...$, and put pure LaTeX (without outer $ delimiters) in expressionLatex and formulaLatex fields.`;

        const systemInstruction = buildHardenedSystemInstruction(baseSystemInstruction, nonce);

        const historyText =
          effectiveHistory.length > 0
            ? effectiveHistory
                .slice(-6)
                .map(
                  (h) =>
                    `${h.role === 'user' ? 'Student' : 'Tutor'}: ${sanitizeUntrustedPromptText(h.text)}`
                )
                .join('\n')
            : '';

        const userDisplayPrompt =
          cleanMessage.length > 0
            ? cleanMessage
            : validatedAttachment?.canonicalMimeType === 'application/pdf'
              ? `Analyse pédagogique du document PDF : ${validatedAttachment.safeFileName}`
              : `Analyse OCR de l'exercice manuscrit : ${validatedAttachment?.safeFileName ?? 'exercise-photo.jpg'}`;

        const promptText = [
          cleanExamContext ? wrapUntrustedContent('EXAM_CONTEXT', cleanExamContext, nonce) : '',
          historyText ? wrapUntrustedContent('RECENT_HISTORY', historyText, nonce) : '',
          wrapUntrustedContent('STUDENT_QUESTION', userDisplayPrompt, nonce),
        ]
          .filter(Boolean)
          .join('\n\n');

        parts.push({ text: promptText });

        const ai = resolveAiClient();
        const idempotencyKey = extractAiIdempotencyKey(req);
        const reqAbort = createRequestAbortSignal(req, res);
        let quotaResult;
        try {
          quotaResult = await executeWithAiQuota<{
            parsed: z.infer<typeof tutorSolveOutputSchema>;
            tokenEstimate: number;
            persisted?: PersistedTutorExchange | null;
          }>({
            uid: req.account!.uid,
            endpoint,
            idempotencyKey,
            signal: reqAbort.signal,
            timeoutMs: validatedAttachment ? GEMINI_TIMEOUT_MULTIMODAL_MS : GEMINI_TIMEOUT_TEXT_MS,
            requestPayloadForHash: {
              conversationId: conversationId ?? null,
              userDisplayPrompt,
              subject: cleanSubject,
              dialect,
              tone,
              examContext: cleanExamContext || null,
              attachmentMime: validatedAttachment?.canonicalMimeType ?? null,
              attachmentBytes: validatedAttachment?.byteLength ?? 0,
              attachmentSha: validatedAttachment?.sha256Prefix ?? null,
            },
            modelName: MODEL_NAME,
            metadata: {
              subject: cleanSubject.slice(0, 120),
              dialect,
              tone,
              hasAttachment: Boolean(validatedAttachment),
            },
            run: async (ctx) =>
              defaultGeminiConcurrencyLimiter.run(
                req.account!.uid,
                async () => {
                  ctx.assertNotCancelled();
                  const response = await ai.models.generateContent({
                    model: MODEL_NAME,
                    contents: { parts },
                    config: {
                      abortSignal: ctx.signal,
                      systemInstruction,
                      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                      responseMimeType: 'application/json',
                      responseSchema: {
                        type: Type.OBJECT,
                        properties: {
                          intro: {
                            type: Type.STRING,
                            description:
                              'Warm bilingual opening acknowledging the exact concept or transcribed problem.',
                          },
                          expressionLatex: {
                            type: Type.STRING,
                            description:
                              'Main target formula or equation in pure LaTeX without $ delimiters.',
                          },
                          steps: {
                            type: Type.ARRAY,
                            description: '2 to 4 structured ONEC teaching steps.',
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                title: { type: Type.STRING },
                                badge: { type: Type.STRING },
                                explanation: { type: Type.STRING },
                                formulaLatex: {
                                  type: Type.STRING,
                                  description: 'Key calculation line in pure LaTeX without $ delimiters.',
                                },
                              },
                              required: ['title', 'badge', 'explanation', 'formulaLatex'],
                            },
                          },
                          geometricNote: {
                            type: Type.STRING,
                            description:
                              'Graphical, physical, or conceptual interpretation aligned with curriculum standards.',
                          },
                          trapWarning: {
                            type: Type.STRING,
                            description: 'Common exam mistake or barème point-loss trap to avoid.',
                          },
                          followUpPrompt: {
                            type: Type.STRING,
                            description: 'Short suggested next question or checkpoint for the student.',
                          },
                        },
                        required: [
                          'intro',
                          'expressionLatex',
                          'steps',
                          'geometricNote',
                          'trapWarning',
                          'followUpPrompt',
                        ],
                      },
                    },
                  });

                  ctx.assertNotCancelled();
                  const parsed = parseAndValidateAiJson(response.text, tutorSolveOutputSchema, {
                    endpoint,
                  });
                  const tokenEstimate = Math.ceil(
                    (promptText.length + (response.text?.length ?? 0)) / 4
                  );

                  let persisted: PersistedTutorExchange | null = null;

                  if (conversationId) {
                    const saved = await ctx.runPersist((persistSignal) =>
                      appendConversationExchange(
                        {
                          uid: req.account!.uid,
                          conversationId,
                          userText: userDisplayPrompt,
                          attachmentName: validatedAttachment?.safeFileName ?? null,
                          attachmentMimeType: validatedAttachment?.canonicalMimeType ?? null,
                          assistantContent: parsed.intro,
                          structuredJson: parsed as Record<string, unknown>,
                          tokenEstimate,
                          idempotencyKey: idempotencyKey ?? null,
                        },
                        { signal: persistSignal }
                      )
                    );
                    if (saved) {
                      persisted = {
                        conversationId: saved.conversation.id,
                        userMessageId: saved.userMessage.id,
                        assistantMessageId: saved.assistantMessage.id,
                        conversationTitle: saved.conversation.title,
                        messageCount: saved.conversation.messageCount,
                        userMessage: saved.userMessage,
                        assistantMessage: saved.assistantMessage,
                      };
                    }
                  }

                  return { data: { parsed, tokenEstimate, persisted }, tokenEstimate };
                },
                ctx.signal
              ),
          });
        } finally {
          reqAbort.cleanup();
        }

        const parsed = quotaResult.data.parsed;
        let persisted = quotaResult.data.persisted ?? null;

        if (conversationId && !persisted) {
          const saved = await appendConversationExchange({
            uid: req.account!.uid,
            conversationId,
            userText: userDisplayPrompt,
            attachmentName: validatedAttachment?.safeFileName ?? null,
            attachmentMimeType: validatedAttachment?.canonicalMimeType ?? null,
            assistantContent: parsed.intro,
            structuredJson: parsed as Record<string, unknown>,
            tokenEstimate: quotaResult.data.tokenEstimate,
            idempotencyKey: idempotencyKey ?? null,
          });
          if (saved) {
            persisted = {
              conversationId: saved.conversation.id,
              userMessageId: saved.userMessage.id,
              assistantMessageId: saved.assistantMessage.id,
              conversationTitle: saved.conversation.title,
              messageCount: saved.conversation.messageCount,
              userMessage: saved.userMessage,
              assistantMessage: saved.assistantMessage,
            };
          }
        }

        return res.json({
          ...parsed,
          persisted,
          userMessage: persisted?.userMessage ?? null,
          assistantMessage: persisted?.assistantMessage ?? null,
          usage: quotaResult.usage,
          idempotentReplay: quotaResult.idempotentReplay,
        });
      } catch (err) {
        return handleAiRouteError(res, err, 'Failed to generate AI tutor response.', {
          req,
          endpoint,
        });
      }
    }
  );
}
