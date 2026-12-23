import { ThinkingLevel, Type } from '@google/genai';
import type express from 'express';
import { appendConversationExchange, assertConversationWritable } from '../db/tutor.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import { executeWithAiQuota } from '../services/aiQuotaService.ts';
import {
  AI_TEXT_ONLY_BODY_LIMIT_BYTES,
  assertNoPromptInjection,
  buildHardenedSystemInstruction,
  createArtifactOutputSchema,
  createPromptBoundaryNonce,
  defaultGeminiConcurrencyLimiter,
  enforceAiBodySizeLimit,
  enforceAiRateLimits,
  extractClientIp,
  GEMINI_TIMEOUT_TEXT_MS,
  parseAndValidateAiJson,
  recordAiSecurityEvent,
  sanitizeUntrustedPromptText,
  tutorGenerateArtifactRequestSchema,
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
import type { RouteDependencies } from './tutorAndPracticeRoutes.ts';

export function registerTutorArtifactRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'resolveAiClient'>
): void {
  const { requireAuth, resolveAiClient } = deps;

  app.post(
    '/api/tutor/generate-artifact',
    requireAuth,
    enforceAiBodySizeLimit(AI_TEXT_ONLY_BODY_LIMIT_BYTES, '/api/tutor/generate-artifact'),
    async (req: AuthRequest, res) => {
      const endpoint = '/api/tutor/generate-artifact' as const;
      try {
        const rl = await enforceAiRateLimits({
          uid: req.account!.uid,
          ip: extractClientIp(req),
          endpoint,
        });
        setAiRateLimitHeaders(res, rl);

        const validated = validateRequestPayload(
          tutorGenerateArtifactRequestSchema,
          req.body ?? {}
        );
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

        const { mode, subject, topic, dialect, conversationId } = validated.data;

        if (conversationId) {
          await assertConversationWritable(req.account!.uid, conversationId);
        }

        const cleanSubject = sanitizeUntrustedPromptText(subject);
        const cleanTopic = sanitizeUntrustedPromptText(topic);

        assertNoPromptInjection([
          { label: 'subject', value: cleanSubject },
          { label: 'topic', value: cleanTopic },
        ]);

        const sp = req.account!.studentProfile;
        const langDesc =
          dialect === 'ar'
            ? 'Algerian pedagogical Arabic with French STEM formulas where standard in Algeria'
            : dialect === 'fr'
              ? 'Clear academic French aligned with Algerian ONEC curriculum'
              : 'Clear academic English referencing Algerian curriculum terminology';

        const nonce = createPromptBoundaryNonce();
        const wrappedTopic = wrapUntrustedContent('TOPIC', cleanTopic, nonce);
        const wrappedSubject = wrapUntrustedContent('SUBJECT', cleanSubject, nonce);

        let prompt = '';
        let responseSchema: Record<string, unknown> = {};

        if (mode === 'QUIZ') {
          prompt = `Generate a 4-question Algerian ${sp.educationLevel} (${sp.branch}) educational quiz.\n${wrappedSubject}\n${wrappedTopic}\nLanguage: ${langDesc}. Include 3 multiple-choice questions and 1 True/False question, with clear explanations that teach the concept.`;
          responseSchema = {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              summary: { type: Type.STRING },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    questionType: { type: Type.STRING },
                    prompt: { type: Type.STRING },
                    options: { type: Type.ARRAY, items: { type: Type.STRING } },
                    correctIndex: { type: Type.INTEGER },
                    explanation: { type: Type.STRING },
                  },
                  required: ['questionType', 'prompt', 'options', 'correctIndex', 'explanation'],
                },
              },
            },
            required: ['title', 'summary', 'questions'],
          };
        } else if (mode === 'STUDY_PLAN') {
          prompt = `Create a 4-week personalized Algerian ${sp.educationLevel} (${sp.branch}) study plan.\n${wrappedSubject}\n${wrappedTopic}\nStudent target grade: ${sp.targetGrade}/20. Daily study budget: ${sp.dailyGoalMinutes} minutes. Language: ${langDesc}.`;
          responseSchema = {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              summary: { type: Type.STRING },
              weeks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    weekLabel: { type: Type.STRING },
                    focusGoal: { type: Type.STRING },
                    keyChapters: { type: Type.ARRAY, items: { type: Type.STRING } },
                    practiceMilestone: { type: Type.STRING },
                  },
                  required: ['weekLabel', 'focusGoal', 'keyChapters', 'practiceMilestone'],
                },
              },
            },
            required: ['title', 'summary', 'weeks'],
          };
        } else {
          prompt = `Create a 7-day spaced-repetition (Ebbinghaus) revision schedule for an Algerian ${sp.educationLevel} (${sp.branch}) student.\n${wrappedSubject}\n${wrappedTopic}\nDaily study budget: ${sp.dailyGoalMinutes} minutes. Language: ${langDesc}.`;
          responseSchema = {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              summary: { type: Type.STRING },
              days: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    dayLabel: { type: Type.STRING },
                    durationMinutes: { type: Type.INTEGER },
                    focusTopic: { type: Type.STRING },
                    method: { type: Type.STRING },
                  },
                  required: ['dayLabel', 'durationMinutes', 'focusTopic', 'method'],
                },
              },
            },
            required: ['title', 'summary', 'days'],
          };
        }

        const outputSchema = createArtifactOutputSchema(mode);
        const idempotencyKey = extractAiIdempotencyKey(req);
        const reqAbort = createRequestAbortSignal(req, res);
        let quotaResult;
        try {
          quotaResult = await executeWithAiQuota<{
            artifact: Record<string, unknown>;
            tokenEstimate: number;
            persisted?: {
              conversationId: number;
              userMessageId: number;
              assistantMessageId: number;
              conversationTitle: string;
              messageCount: number;
            } | null;
          }>({
            uid: req.account!.uid,
            endpoint,
            idempotencyKey,
            signal: reqAbort.signal,
            timeoutMs: GEMINI_TIMEOUT_TEXT_MS,
            requestPayloadForHash: {
              mode,
              subject: cleanSubject,
              topic: cleanTopic,
              dialect,
              conversationId: conversationId ?? null,
            },
            modelName: MODEL_NAME,
            metadata: { mode, subject: cleanSubject, dialect },
            run: async (ctx) =>
              defaultGeminiConcurrencyLimiter.run(
                req.account!.uid,
                async () => {
                  ctx.assertNotCancelled();
                  const ai = resolveAiClient();
                  const response = await ai.models.generateContent({
                    model: MODEL_NAME,
                    contents: prompt,
                    config: {
                      abortSignal: ctx.signal,
                      systemInstruction: buildHardenedSystemInstruction(
                        'You are FAHAMNI AI Educational Generator for Algerian students. Produce rigorous, curriculum-accurate structured study materials.',
                        nonce
                      ),
                      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                      responseMimeType: 'application/json',
                      responseSchema,
                    },
                  });

                  ctx.assertNotCancelled();
                  const artifact = parseAndValidateAiJson(response.text, outputSchema, {
                    endpoint,
                  }) as Record<string, unknown>;
                  const tokenEstimate = Math.ceil((prompt.length + (response.text?.length ?? 0)) / 4);

                  let persisted: {
                    conversationId: number;
                    userMessageId: number;
                    assistantMessageId: number;
                    conversationTitle: string;
                    messageCount: number;
                  } | null = null;

                  if (conversationId) {
                    const modeLabel =
                      mode === 'QUIZ'
                        ? `Générer un Quiz IA : ${cleanTopic}`
                        : mode === 'STUDY_PLAN'
                          ? `Plan d'étude personnalisé : ${cleanTopic}`
                          : `Planning de révision 7 jours : ${cleanTopic}`;
                    const saved = await ctx.runPersist((persistSignal) =>
                      appendConversationExchange(
                        {
                          uid: req.account!.uid,
                          conversationId,
                          userText: `[${cleanSubject}] ${modeLabel}`,
                          assistantContent: String(artifact.summary ?? artifact.title ?? modeLabel),
                          structuredJson: {
                            artifactType: mode,
                            artifact,
                          },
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
                      };
                    }
                  }

                  return { data: { artifact, tokenEstimate, persisted }, tokenEstimate };
                },
                ctx.signal
              ),
          });
        } finally {
          reqAbort.cleanup();
        }

        const artifact = quotaResult.data.artifact;
        let persisted = quotaResult.data.persisted ?? null;
        if (conversationId && !persisted) {
          const modeLabel =
            mode === 'QUIZ'
              ? `Générer un Quiz IA : ${cleanTopic}`
              : mode === 'STUDY_PLAN'
                ? `Plan d'étude personnalisé : ${cleanTopic}`
                : `Planning de révision 7 jours : ${cleanTopic}`;
          const saved = await appendConversationExchange({
            uid: req.account!.uid,
            conversationId,
            userText: `[${cleanSubject}] ${modeLabel}`,
            assistantContent: String(artifact.summary ?? artifact.title ?? modeLabel),
            structuredJson: {
              artifactType: mode,
              artifact,
            },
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
            };
          }
        }

        return res.json({
          mode,
          artifact,
          persisted,
          usage: quotaResult.usage,
          idempotentReplay: quotaResult.idempotentReplay,
        });
      } catch (err) {
        return handleAiRouteError(res, err, 'Failed to generate educational content.', {
          req,
          endpoint,
        });
      }
    }
  );
}
