import { ThinkingLevel, Type } from '@google/genai';
import type express from 'express';
import { applyPdfSecurityHeaders, sanitizePdfFilename } from '../db/documents.ts';
import {
  appendConversationExchange,
  assertConversationWritable,
  createConversation,
  deleteConversation,
  getConversationForPdfExport,
  getConversationWithMessages,
  getDailyAiUsage,
  getRecentConversationContext,
  listUserConversations,
  setMessageFeedback,
  TutorPersistenceError,
  updateConversation,
} from '../db/tutor.ts';
import { recordAuditLog } from '../db/users.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import { type DailyAiUsage, executeWithAiQuota } from '../services/aiQuotaService.ts';
import {
  AI_TEXT_ONLY_BODY_LIMIT_BYTES,
  AI_TUTOR_SOLVE_BODY_LIMIT_BYTES,
  ALLOWED_TUTOR_ATTACHMENT_MIMES,
  assertNoPromptInjection,
  buildHardenedSystemInstruction,
  createArtifactOutputSchema,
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
  tutorGenerateArtifactRequestSchema,
  tutorSolveOutputSchema,
  tutorSolveRequestSchema,
  validateAndDecodeAttachment,
  validateRequestPayload,
  wrapUntrustedContent,
} from '../services/aiSecurityService.ts';
import { generateTutorConversationPdfBuffer } from '../services/tutorPdfExportService.ts';
import { handleApiRouteError } from './routeErrorHandler.ts';
import {
  createRequestAbortSignal,
  extractAiIdempotencyKey,
  handleAiRouteError,
  MODEL_NAME,
  type RouteDependencies,
  setAiRateLimitHeaders,
} from './aiRouteHelpers.ts';
import {
  createConversationSchema,
  feedbackSchema,
  updateConversationSchema,
} from './apiSchemas.ts';

export function registerTutorRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'resolveAiClient'>
): void {
  const { requireAuth, resolveAiClient } = deps;

  app.get('/api/tutor/usage', requireAuth, async (req: AuthRequest, res) => {
    try {
      const usage = await getDailyAiUsage(req.account!);
      return res.json({ usage });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to fetch AI usage.');
    }
  });

  app.get('/api/tutor/conversations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const { conversations, usage, pagination } = await listUserConversations(req.account!, {
        subject: typeof req.query.subject === 'string' ? req.query.subject : undefined,
        savedOnly: req.query.savedOnly === 'true',
        limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : 20,
        beforeUpdatedAt:
          typeof req.query.beforeUpdatedAt === 'string' ? req.query.beforeUpdatedAt : undefined,
        beforeId: typeof req.query.beforeId === 'string' ? Number(req.query.beforeId) : undefined,
      });
      return res.json({ conversations, usage, pagination });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to list conversations.');
    }
  });

  app.post('/api/tutor/conversations', requireAuth, async (req: AuthRequest, res) => {
    try {
      const body = validateRequestPayload(createConversationSchema, req.body);
      const conversation = await createConversation(req.account!, body);
      return res.status(201).json({ conversation });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create conversation.');
    }
  });

  app.get('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const conversationId = Number(req.params.id);
      if (!Number.isInteger(conversationId) || conversationId <= 0) {
        return res.status(400).json({ error: 'Invalid conversation ID.', code: 'INVALID_CONVERSATION_ID' });
      }

      const { conversation, messages, pagination } = await getConversationWithMessages(
        req.account!,
        conversationId,
        {
          limit: typeof req.query.limit === 'string' ? Number(req.query.limit) : 40,
          beforeMessageId:
            typeof req.query.beforeMessageId === 'string'
              ? Number(req.query.beforeMessageId)
              : undefined,
        }
      );

      return res.json({ conversation, messages, pagination });
    } catch (error) {
      if (error instanceof TutorPersistenceError && error.code === 'CONVERSATION_NOT_FOUND') {
        return res.status(404).json({ error: error.message, code: error.code });
      }
      return handleApiRouteError(res, req, error, 'Unable to fetch conversation.');
    }
  });

  app.patch('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const conversationId = Number(req.params.id);
      if (!Number.isInteger(conversationId) || conversationId <= 0) {
        return res.status(400).json({ error: 'Invalid conversation ID.', code: 'INVALID_CONVERSATION_ID' });
      }

      const patch = validateRequestPayload(updateConversationSchema, req.body);
      const conversation = await updateConversation(req.account!, conversationId, patch);
      return res.json({ conversation });
    } catch (error) {
      if (error instanceof TutorPersistenceError && error.code === 'CONVERSATION_NOT_FOUND') {
        return res.status(404).json({ error: error.message, code: error.code });
      }
      return handleApiRouteError(res, req, error, 'Unable to update conversation.');
    }
  });

  app.delete('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const conversationId = Number(req.params.id);
      if (!Number.isInteger(conversationId) || conversationId <= 0) {
        return res.status(400).json({ error: 'Invalid conversation ID.', code: 'INVALID_CONVERSATION_ID' });
      }

      const result = await deleteConversation(req.account!, conversationId);
      return res.json(result);
    } catch (error) {
      if (error instanceof TutorPersistenceError && error.code === 'CONVERSATION_NOT_FOUND') {
        return res.status(404).json({ error: error.message, code: error.code });
      }
      return handleApiRouteError(res, req, error, 'Unable to delete conversation.');
    }
  });

  app.post('/api/tutor/messages/:id/feedback', requireAuth, async (req: AuthRequest, res) => {
    try {
      const messageId = Number(req.params.id);
      if (!Number.isInteger(messageId) || messageId <= 0) {
        return res.status(400).json({ error: 'Invalid message ID.', code: 'INVALID_MESSAGE_ID' });
      }

      const { rating } = validateRequestPayload(feedbackSchema, req.body);
      const result = await setMessageFeedback(req.account!, messageId, rating);
      return res.json(result);
    } catch (error) {
      if (error instanceof TutorPersistenceError && error.code === 'MESSAGE_NOT_FOUND') {
        return res.status(404).json({ error: error.message, code: error.code });
      }
      return handleApiRouteError(res, req, error, 'Unable to record message feedback.');
    }
  });

  app.get('/api/tutor/conversations/:id/export-pdf', requireAuth, async (req: AuthRequest, res) => {
    try {
      const conversationId = Number(req.params.id);
      if (!Number.isInteger(conversationId) || conversationId <= 0) {
        return res.status(400).json({ error: 'Invalid conversation ID.', code: 'INVALID_CONVERSATION_ID' });
      }

      const exportData = await getConversationForPdfExport(req.account!, conversationId);
      const pdfBuffer = await generateTutorConversationPdfBuffer(exportData);

      applyPdfSecurityHeaders(res, 'public-revalidate');
      const safeFilename = sanitizePdfFilename(
        `FAHAMNI_AI_Tutor_${exportData.conversation.title.replace(/[^a-zA-Z0-9_\-\s]/g, '')}.pdf`,
        `tutor_session_${conversationId}.pdf`
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
      res.setHeader('Content-Length', String(pdfBuffer.length));
      return res.send(pdfBuffer);
    } catch (error) {
      if (error instanceof TutorPersistenceError && error.code === 'CONVERSATION_NOT_FOUND') {
        return res.status(404).json({ error: error.message, code: error.code });
      }
      return handleApiRouteError(res, req, error, 'Unable to export conversation PDF.');
    }
  });

  app.post(
    '/api/tutor/solve',
    requireAuth,
    enforceAiBodySizeLimit(AI_TUTOR_SOLVE_BODY_LIMIT_BYTES),
    async (req: AuthRequest, res) => {
      const endpointName = '/api/tutor/solve';
      const clientIp = extractClientIp(req);
      const idempotencyKey = extractAiIdempotencyKey(req);

      try {
        const rateLimitResult = await enforceAiRateLimits({
          endpoint: endpointName,
          account: req.account!,
          clientIp,
        });

        if (!rateLimitResult.allowed) {
          setAiRateLimitHeaders(res, rateLimitResult);
          return res.status(429).json({
            error: rateLimitResult.retryAfterSeconds
              ? `Trop de requêtes. Veuillez reessayer dans ${rateLimitResult.retryAfterSeconds} secondes.`
              : 'Trop de requêtes.',
            code: 'RATE_LIMIT_EXCEEDED',
            retryAfterSeconds: rateLimitResult.retryAfterSeconds,
          });
        }

        const body = validateRequestPayload(tutorSolveRequestSchema, req.body);
        const sanitizeRes = sanitizeUntrustedPromptText(body.text);

        assertNoPromptInjection(sanitizeRes.sanitizedText, {
          endpoint: endpointName,
          account: req.account!,
          clientIp,
        });

        let decodedAttachment: ReturnType<typeof validateAndDecodeAttachment> | undefined;
        if (body.attachmentBase64 && body.attachmentName) {
          decodedAttachment = validateAndDecodeAttachment(
            body.attachmentBase64,
            body.attachmentName,
            ALLOWED_TUTOR_ATTACHMENT_MIMES
          );
        }

        await assertConversationWritable(req.account!, body.conversationId);
        const recentContext = await getRecentConversationContext(body.conversationId, 6);

        const promptNonce = createPromptBoundaryNonce();
        const systemInstruction = buildHardenedSystemInstruction({
          featureContext: 'Socratic step-by-step tutoring in Algerian BAC/BEM curriculum',
          userDialect: req.account!.studentProfile.preferredDialect,
          pedagogicStyle: req.account!.studentProfile.pedagogicStyle,
          promptNonce,
        });

        const contentsPayload = [
          ...recentContext.map((msg) => ({
            role: msg.role === 'assistant' ? ('model' as const) : ('user' as const),
            parts: [{ text: wrapUntrustedContent(msg.content, promptNonce) }],
          })),
          {
            role: 'user' as const,
            parts: [
              ...(decodedAttachment
                ? [
                    {
                      inlineData: {
                        mimeType: decodedAttachment.mimeType,
                        data: decodedAttachment.buffer.toString('base64'),
                      },
                    },
                  ]
                : []),
              {
                text: wrapUntrustedContent(
                  `Matière: ${body.subjectName || 'Mathématiques'}\nQuestion de l'étudiant:\n${sanitizeRes.sanitizedText}`,
                  promptNonce
                ),
              },
            ],
          },
        ];

        const outputSchema = createTutorSolveResponseSchema();

        const timeoutMs = decodedAttachment ? GEMINI_TIMEOUT_MULTIMODAL_MS : GEMINI_TIMEOUT_TEXT_MS;

        const aiExecutionResult = await executeWithAiQuota({
          endpoint: endpointName,
          account: req.account!,
          idempotencyKey,
          units: 1,
          fn: async () => {
            return defaultGeminiConcurrencyLimiter.run(async () => {
              const client = resolveAiClient();
              const abortSignal = createRequestAbortSignal(timeoutMs);

              return client.models.generateContent({
                model: MODEL_NAME,
                contents: contentsPayload,
                config: {
                  systemInstruction,
                  responseMimeType: 'application/json',
                  responseSchema: outputSchema,
                  temperature: 0.2,
                  maxOutputTokens: 2048,
                  thinkingConfig: {
                    thinkingLevel: ThinkingLevel.MINIMAL,
                  },
                },
                signal: abortSignal,
              });
            });
          },
        });

        setAiRateLimitHeaders(res, rateLimitResult);

        const structuredOutput = parseAndValidateAiJson(
          aiExecutionResult.result.text || '',
          tutorSolveOutputSchema
        );

        const exchange = await appendConversationExchange({
          account: req.account!,
          conversationId: body.conversationId,
          userText: sanitizeRes.sanitizedText,
          assistantText: structuredOutput.intro || 'Voici la résolution détaillée.',
          structuredJson: structuredOutput,
          attachmentName: decodedAttachment?.filename,
          attachmentMimeType: decodedAttachment?.mimeType,
          idempotencyKey,
        });

        return res.json({
          userMessage: exchange.userMessage,
          assistantMessage: exchange.assistantMessage,
          usage: aiExecutionResult.quotaSnapshot,
        });
      } catch (error) {
        return handleAiRouteError(res, req, error, 'ai_tutor_solve_error');
      }
    }
  );

  app.post(
    '/api/tutor/generate-artifact',
    requireAuth,
    enforceAiBodySizeLimit(AI_TEXT_ONLY_BODY_LIMIT_BYTES),
    async (req: AuthRequest, res) => {
      const endpointName = '/api/tutor/generate-artifact';
      const clientIp = extractClientIp(req);
      const idempotencyKey = extractAiIdempotencyKey(req);

      try {
        const rateLimitResult = await enforceAiRateLimits({
          endpoint: endpointName,
          account: req.account!,
          clientIp,
        });

        if (!rateLimitResult.allowed) {
          setAiRateLimitHeaders(res, rateLimitResult);
          return res.status(429).json({
            error: rateLimitResult.retryAfterSeconds
              ? `Trop de requêtes. Veuillez réessayez dans ${rateLimitResult.retryAfterSeconds} secondes.`
              : 'Trop de requêtes.',
            code: 'RATE_LIMIT_EXCEEDED',
            retryAfterSeconds: rateLimitResult.retryAfterSeconds,
          });
        }

        const body = validateRequestPayload(tutorGenerateArtifactRequestSchema, req.body);
        const sanitizeRes = sanitizeUntrustedPromptText(body.topic);

        assertNoPromptInjection(sanitizeRes.sanitizedText, {
          endpoint: endpointName,
          account: req.account!,
          clientIp,
        });

        if (body.conversationId) {
          await assertConversationWritable(req.account!, body.conversationId);
        }

        const promptNonce = createPromptBoundaryNonce();
        const systemInstruction = buildHardenedSystemInstruction({
          featureContext: `Generating structured educational artifact of type ${body.artifactType} for Algerian curriculum`,
          userDialect: req.account!.studentProfile.preferredDialect,
          pedagogicStyle: req.account!.studentProfile.pedagogicStyle,
          promptNonce,
        });

        const outputSchema = createArtifactResponseSchema(body.artifactType);

        const aiExecutionResult = await executeWithAiQuota({
          endpoint: endpointName,
          account: req.account!,
          idempotencyKey,
          units: 1,
          fn: async () => {
            return defaultGeminiConcurrencyLimiter.run(async () => {
              const client = resolveAiClient();
              const abortSignal = createRequestAbortSignal(GEMINI_TIMEOUT_TEXT_MS);

              return client.models.generateContent({
                model: MODEL_NAME,
                contents: [
                  {
                    role: 'user',
                    parts: [
                      {
                        text: wrapUntrustedContent(
                          `Génère un artefact structuré de type ${body.artifactType} sur le sujet suivant:\n${sanitizeRes.sanitizedText}`,
                          promptNonce
                        ),
                      },
                    ],
                  },
                ],
                config: {
                  systemInstruction,
                  responseMimeType: 'application/json',
                  responseSchema: outputSchema,
                  temperature: 0.2,
                  maxOutputTokens: 2048,
                  thinkingConfig: {
                    thinkingLevel: ThinkingLevel.MINIMAL,
                  },
                },
                signal: abortSignal,
              });
            });
          },
        });

        setAiRateLimitHeaders(res, rateLimitResult);

        const artifactJson = JSON.parse(aiExecutionResult.result.text || '{}');
        const artifactEnvelope = {
          artifactType: body.artifactType,
          artifact: artifactJson,
        };

        if (body.conversationId) {
          const exchange = await appendConversationExchange({
            account: req.account!,
            conversationId: body.conversationId,
            userText: `[Demande d'artefact ${body.artifactType}: ${sanitizeRes.sanitizedText}]`,
            assistantText: `Artefact ${body.artifactType} généré avec succès.`,
            structuredJson: artifactEnvelope,
            idempotencyKey,
          });

          return res.json({
            message: exchange.assistantMessage,
            usage: aiExecutionResult.quotaSnapshot,
          });
        }

        return res.json({
          artifact: artifactEnvelope,
          usage: aiExecutionResult.quotaSnapshot,
        });
      } catch (error) {
        return handleAiRouteError(res, req, error, 'ai_tutor_artifact_error');
      }
    }
  );
}

function createTutorSolveResponseSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      intro: { type: Type.STRING },
      expressionLatex: { type: Type.STRING },
      steps: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            badge: { type: Type.STRING },
            explanation: { type: Type.STRING },
            formulaLatex: { type: Type.STRING },
          },
          required: ['title', 'badge', 'explanation', 'formulaLatex'],
        },
      },
      geometricNote: { type: Type.STRING },
      trapWarning: { type: Type.STRING },
      followUpPrompt: { type: Type.STRING },
    },
    required: [
      'intro',
      'expressionLatex',
      'steps',
      'geometricNote',
      'trapWarning',
      'followUpPrompt',
    ],
  };
}

function createArtifactResponseSchema(artifactType: 'QUIZ' | 'STUDY_PLAN' | 'REVISION_SCHEDULE') {
  if (artifactType === 'QUIZ') {
    return {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        subjectName: { type: Type.STRING },
        summary: { type: Type.STRING },
        questions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              questionText: { type: Type.STRING },
              options: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              correctIndex: { type: Type.INTEGER },
              explanation: { type: Type.STRING },
            },
            required: ['questionText', 'options', 'correctIndex', 'explanation'],
          },
        },
      },
      required: ['title', 'subjectName', 'summary', 'questions'],
    };
  }

  if (artifactType === 'STUDY_PLAN') {
    return {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        targetLevel: { type: Type.STRING },
        summary: { type: Type.STRING },
        weeks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              weekTitle: { type: Type.STRING },
              focusGoal: { type: Type.STRING },
              keyChapters: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              practiceMilestone: { type: Type.STRING },
            },
            required: ['weekTitle', 'focusGoal', 'keyChapters', 'practiceMilestone'],
          },
        },
      },
      required: ['title', 'targetLevel', 'summary', 'weeks'],
    };
  }

  return {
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
