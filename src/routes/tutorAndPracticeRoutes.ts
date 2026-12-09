import { ThinkingLevel, Type } from '@google/genai';
import type express from 'express';
import type { z } from 'zod';
import { applyPdfSecurityHeaders, sanitizePdfFilename } from '../db/documents.ts';
import {
  createMockExamSession,
  findPracticeAttemptByIdempotencyKey,
  getExerciseById,
  getMockExamSessionState,
  getPublicExerciseById,
  gradeAndPersistExerciseAnswer,
  listPracticeExercises,
  listStudentAttempts,
  recordMockExamAttempt,
  updateMockExamSessionSujet,
  upsertMockExamSessionGrade,
  verifyMockExamSessionForGrading,
} from '../db/practice.ts';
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
  AI_EXAM_GRADE_BODY_LIMIT_BYTES,
  AI_TEXT_ONLY_BODY_LIMIT_BYTES,
  AI_TUTOR_SOLVE_BODY_LIMIT_BYTES,
  ALLOWED_IMAGE_MIMES,
  ALLOWED_TUTOR_ATTACHMENT_MIMES,
  assertNoPromptInjection,
  buildHardenedSystemInstruction,
  createArtifactOutputSchema,
  createExamGradeOutputSchema,
  createPracticeGradeOutputSchema,
  createPromptBoundaryNonce,
  defaultGeminiConcurrencyLimiter,
  enforceAiBodySizeLimit,
  enforceAiRateLimits,
  examGradeRequestSchema,
  extractClientIp,
  GEMINI_TIMEOUT_MULTIMODAL_MS,
  GEMINI_TIMEOUT_TEXT_MS,
  parseAndValidateAiJson,
  practiceHintOutputSchema,
  practiceHintRequestSchema,
  practiceSubmitAnswerRequestSchema,
  recordAiSecurityEvent,
  resolveAuthoritativeExamExercise,
  sanitizeUntrustedPromptText,
  tutorGenerateArtifactRequestSchema,
  tutorSolveOutputSchema,
  tutorSolveRequestSchema,
  validateAndDecodeAttachment,
  validateRequestPayload,
  wrapUntrustedContent,
} from '../services/aiSecurityService.ts';
import { AssessmentError } from '../services/gradingValidation.ts';
import { persistStudyGoalProgress } from '../services/studyGoalService.ts';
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
  createMockSessionSchema,
  feedbackSchema,
  recordMockAttemptSchema,
  updateConversationSchema,
  updateMockSessionSujetSchema,
} from './apiSchemas.ts';
import {
  createArtifactResponseSchema,
  createPracticeHintResponseSchema,
  createTutorSolveResponseSchema,
} from './tutorAndPracticeSchemas.ts';

/**
 * Public (client-facing) representation of a persisted AI message, mirroring the
 * `DbMessage` shape consumed by the AI Tutor view.
 */
type PublicTutorMessage = NonNullable<
  Awaited<ReturnType<typeof appendConversationExchange>>
>['userMessage'];

type PersistedTutorExchange = {
  conversationId: number;
  userMessageId: number;
  assistantMessageId: number;
  conversationTitle: string;
  messageCount: number;
  userMessage?: PublicTutorMessage;
  assistantMessage?: PublicTutorMessage;
};

export function registerTutorAndPracticeRoutes(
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
      const savedOnly = req.query.savedOnly === 'true';
      const subject = typeof req.query.subject === 'string' ? req.query.subject : undefined;
      const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const limit =
        rawLimit !== undefined && Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
      const cursorUpdatedAt =
        typeof req.query.cursorUpdatedAt === 'string' && req.query.cursorUpdatedAt.trim()
          ? req.query.cursorUpdatedAt.trim()
          : undefined;
      const rawCursorId =
        typeof req.query.cursorId === 'string' ? Number(req.query.cursorId) : undefined;
      const cursorId =
        rawCursorId !== undefined && Number.isInteger(rawCursorId) && rawCursorId > 0
          ? rawCursorId
          : undefined;

      const [page, usage] = await Promise.all([
        listUserConversations(req.account!.uid, {
          savedOnly,
          subject,
          limit,
          cursorUpdatedAt,
          cursorId,
        }),
        getDailyAiUsage(req.account!),
      ]);
      return res.json({
        conversations: page.conversations,
        pagination: page.pagination,
        usage,
      });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to load conversations.');
    }
  });

  app.post('/api/tutor/conversations', requireAuth, async (req: AuthRequest, res) => {
    const parsed = createConversationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid conversation parameters.',
      });
    }

    try {
      const shortName = req.account!.fullName.split(' ')[0] || '';
      const result = await createConversation(req.account!.uid, {
        ...parsed.data,
        dialect: parsed.data.dialect ?? req.account!.preferredLang,
        studentShortName: shortName,
      });
      return res.status(201).json(result);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create conversation.');
    }
  });

  app.get('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }

    const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
    const limit =
      rawLimit !== undefined && Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
    const rawBefore =
      typeof req.query.beforeMessageId === 'string'
        ? Number(req.query.beforeMessageId)
        : undefined;
    const beforeMessageId =
      rawBefore !== undefined && Number.isInteger(rawBefore) && rawBefore > 0
        ? rawBefore
        : undefined;

    try {
      const data = await getConversationWithMessages(req.account!.uid, convId, {
        limit,
        beforeMessageId,
      });
      if (!data) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      return res.json(data);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to load conversation.');
    }
  });

  app.get(
    '/api/tutor/conversations/:id/export-pdf',
    requireAuth,
    async (req: AuthRequest, res) => {
      const convId = Number(req.params.id);
      if (!Number.isInteger(convId) || convId <= 0) {
        return res.status(400).json({ error: 'Invalid conversation ID.' });
      }

      try {
        const data = await getConversationForPdfExport(req.account!.uid, convId);
        if (!data) {
          return res.status(404).json({ error: 'Conversation not found.' });
        }

        const pdfBuffer = await generateTutorConversationPdfBuffer({
          account: req.account!,
          conversation: data.conversation,
          messages: data.messages,
        });

        const downloadName = sanitizePdfFilename(
          `fahamni-tutor-${data.conversation.subjectName}-${data.conversation.title}`
        );

        applyPdfSecurityHeaders(res, {
          disposition: 'attachment',
          filename: downloadName,
          contentLength: pdfBuffer.length,
          cacheMode: 'no-store',
        });
        return res.send(pdfBuffer);
      } catch (error) {
        return handleApiRouteError(
          res,
          req,
          error,
          'Unable to export conversation as PDF.'
        );
      }
    }
  );

  app.patch('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }

    const parsed = updateConversationSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid update fields.',
      });
    }

    try {
      const updated = await updateConversation(req.account!.uid, convId, parsed.data);
      if (!updated) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      return res.json({ conversation: updated });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to update conversation.');
    }
  });

  app.delete('/api/tutor/conversations/:id', requireAuth, async (req: AuthRequest, res) => {
    const convId = Number(req.params.id);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }

    try {
      const deleted = await deleteConversation(req.account!.uid, convId);
      if (!deleted) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      return res.json({ deleted: true, id: convId });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to delete conversation.');
    }
  });

  app.post(
    '/api/tutor/messages/:messageId/feedback',
    requireAuth,
    async (req: AuthRequest, res) => {
      const messageId = Number(req.params.messageId);
      if (!Number.isInteger(messageId) || messageId <= 0) {
        return res.status(400).json({ error: 'Invalid message ID.' });
      }

      const parsed = feedbackSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ error: 'Feedback rating must be 1, -1, or null.' });
      }

      try {
        const updated = await setMessageFeedback(req.account!.uid, messageId, parsed.data.rating);
        if (!updated) {
          return res.status(404).json({ error: 'Message not found.' });
        }
        return res.json({ message: updated });
      } catch (error) {
        return handleApiRouteError(res, req, error, 'Unable to save feedback.');
      }
    }
  );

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
          void recordAiSecurityEvent({
            actorUid: req.account!.uid,
            action: 'AI_VALIDATION_REJECTED',
            endpoint,
            ip: extractClientIp(req),
            reason: validated.message,
            metadata: {
              issuePath: validated.issuePath,
              unrecognizedKeys: validated.unrecognizedKeys,
            },
          });
          return res.status(400).json({ error: validated.message, code: 'AI_INVALID_REQUEST' });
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
          void recordAiSecurityEvent({
            actorUid: req.account!.uid,
            action: 'AI_VALIDATION_REJECTED',
            endpoint,
            ip: extractClientIp(req),
            reason: validated.message,
            metadata: {
              issuePath: validated.issuePath,
              unrecognizedKeys: validated.unrecognizedKeys,
            },
          });
          return res.status(400).json({ error: validated.message, code: 'AI_INVALID_REQUEST' });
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

  // --- Phase 5: Practice Center (MCQ / True-False / Problem-Solving / Mock) & Exam Grader ---

  app.get('/api/practice/exercises', requireAuth, async (req: AuthRequest, res) => {
    try {
      const type = typeof req.query.type === 'string' ? req.query.type.toUpperCase() : 'ALL';
      const rawSub = typeof req.query.subjectId === 'string' ? Number(req.query.subjectId) : NaN;
      const subjectId = Number.isInteger(rawSub) && rawSub > 0 ? rawSub : undefined;

      const [catalog, recentAttempts] = await Promise.all([
        listPracticeExercises({ type, subjectId }),
        listStudentAttempts(req.account!.uid, 12),
      ]);

      return res.json({
        exercises: catalog.exercises,
        quizzes: catalog.quizzes,
        recentAttempts,
      });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to load practice exercises.'
      );
    }
  });

  app.get('/api/practice/exercises/:exerciseId', requireAuth, async (req: AuthRequest, res) => {
    const exerciseId = Number(req.params.exerciseId);
    if (!Number.isInteger(exerciseId) || exerciseId <= 0) {
      return res.status(400).json({ error: 'Invalid exercise ID.' });
    }
    try {
      const exercise = await getPublicExerciseById(exerciseId);
      if (!exercise) {
        return res.status(404).json({ error: 'Exercise not found.' });
      }
      return res.json({ exercise });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to load practice exercise.'
      );
    }
  });

  app.post(
    '/api/practice/submit-answer',
    requireAuth,
    enforceAiBodySizeLimit(AI_TEXT_ONLY_BODY_LIMIT_BYTES, '/api/practice/submit-answer'),
    async (req: AuthRequest, res) => {
      const endpoint = '/api/practice/submit-answer' as const;
      const validated = validateRequestPayload(practiceSubmitAnswerRequestSchema, req.body ?? {});
      if (!validated.ok) {
        const isForbiddenGrading = validated.unrecognizedKeys.some((k) =>
          [
            'score',
            'maxscore',
            'aigradedscore',
            'aifeedback',
            'points',
            'iscorrect',
            'criteria',
          ].includes(k.toLowerCase())
        );
        void recordAiSecurityEvent({
          actorUid: req.account!.uid,
          action: isForbiddenGrading
            ? 'AI_FORBIDDEN_GRADING_FIELD_BLOCKED'
            : 'AI_VALIDATION_REJECTED',
          endpoint,
          ip: extractClientIp(req),
          reason: validated.message,
          metadata: {
            issuePath: validated.issuePath,
            unrecognizedKeys: validated.unrecognizedKeys,
          },
        });
        return res.status(400).json({ error: validated.message, code: 'AI_INVALID_REQUEST' });
      }

      try {
        const idempotencyKey = extractAiIdempotencyKey(req) ?? null;

        if (idempotencyKey) {
          const existingReplay = await findPracticeAttemptByIdempotencyKey({
            uid: req.account!.uid,
            exerciseId: validated.data.exerciseId,
            idempotencyKey,
          });
          if (existingReplay) {
            return res.json(existingReplay);
          }
        }

        const exRow = await getExerciseById(validated.data.exerciseId);
        if (!exRow) {
          return res.status(404).json({ error: 'Exercise not found.', code: 'EXERCISE_NOT_FOUND' });
        }

        const cleanAnswer = sanitizeUntrustedPromptText(validated.data.answer);
        let aiGradedScore: number | undefined;
        let aiFeedback: string | undefined;
        let aiUsage: DailyAiUsage | undefined;
        let aiIdempotentReplay = false;
        let persistedAttemptResult: Awaited<ReturnType<typeof gradeAndPersistExerciseAnswer>> =
          null;

        if (exRow.exercise.exerciseType === 'PROBLEM_SOLVING') {
          const rl = await enforceAiRateLimits({
            uid: req.account!.uid,
            ip: extractClientIp(req),
            endpoint,
          });
          setAiRateLimitHeaders(res, rl);

          assertNoPromptInjection([{ label: 'answer', value: cleanAnswer }]);

          const rawPts = Number(exRow.exercise.points);
          const authoritativeMaxPoints =
            Number.isFinite(rawPts) && rawPts > 0
              ? Math.max(0.25, Math.min(20, Number(rawPts.toFixed(2))))
              : 2;
          const nonce = createPromptBoundaryNonce();
          const gradingPrompt = `Grade this Algerian student's written problem-solving answer strictly on a 0 to ${authoritativeMaxPoints} scale (0.25 pt increments).
Official Exercise Prompt: ${exRow.exercise.promptText}
Server Reference Result: ${exRow.exercise.correctAnswer}
${wrapUntrustedContent('STUDENT_SOLUTION', cleanAnswer, nonce)}`;

          const gradeOutputSchema = createPracticeGradeOutputSchema(authoritativeMaxPoints);

          const reqAbort = createRequestAbortSignal(req, res);
          let quotaResult;
          try {
            quotaResult = await executeWithAiQuota<{ score: number; feedback: string }>({
              uid: req.account!.uid,
              endpoint,
              idempotencyKey: idempotencyKey ?? undefined,
              signal: reqAbort.signal,
              timeoutMs: GEMINI_TIMEOUT_TEXT_MS,
              requestPayloadForHash: {
                exerciseId: validated.data.exerciseId,
                answer: cleanAnswer,
              },
              modelName: MODEL_NAME,
              metadata: {
                exerciseId: validated.data.exerciseId,
                exerciseType: 'PROBLEM_SOLVING',
              },
              run: async (ctx) =>
                defaultGeminiConcurrencyLimiter.run(
                  req.account!.uid,
                  async () => {
                    ctx.assertNotCancelled();
                    const ai = resolveAiClient();
                    const gradeResp = await ai.models.generateContent({
                      model: MODEL_NAME,
                      contents: gradingPrompt,
                      config: {
                        abortSignal: ctx.signal,
                        systemInstruction: buildHardenedSystemInstruction(
                          `You are FAHAMNI ONEC Problem-Solving Grader AI. Evaluate the mathematical/scientific validity of the student solution fairly between 0 and ${authoritativeMaxPoints} points (0.25 pt increments) and return concise constructive feedback in French + Arabic terms.`,
                          nonce
                        ),
                        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                        responseMimeType: 'application/json',
                        responseSchema: {
                          type: Type.OBJECT,
                          properties: {
                            score: { type: Type.NUMBER },
                            feedback: { type: Type.STRING },
                          },
                          required: ['score', 'feedback'],
                        },
                      },
                    });
                    ctx.assertNotCancelled();
                    const graded = parseAndValidateAiJson(gradeResp.text, gradeOutputSchema, {
                      endpoint,
                    });

                    persistedAttemptResult = await ctx.runPersist((persistSignal) =>
                      gradeAndPersistExerciseAnswer(
                        {
                          uid: req.account!.uid,
                          exerciseId: validated.data.exerciseId,
                          submittedAnswer: cleanAnswer,
                          timeSpentSeconds: validated.data.timeSpentSeconds,
                          aiGradedScore: graded.score,
                          aiFeedback: graded.feedback,
                          idempotencyKey,
                        },
                        { signal: persistSignal }
                      )
                    );

                    return {
                      data: graded,
                      tokenEstimate: Math.ceil(
                        (gradingPrompt.length + (gradeResp.text?.length ?? 0)) / 4
                      ),
                    };
                  },
                  ctx.signal
                ),
            });
          } finally {
            reqAbort.cleanup();
          }

          aiGradedScore = quotaResult.data.score;
          aiFeedback = quotaResult.data.feedback;
          aiUsage = quotaResult.usage;
          aiIdempotentReplay = quotaResult.idempotentReplay;
        }

        const result =
          persistedAttemptResult ??
          (await gradeAndPersistExerciseAnswer({
            uid: req.account!.uid,
            exerciseId: validated.data.exerciseId,
            submittedAnswer: cleanAnswer,
            timeSpentSeconds: validated.data.timeSpentSeconds,
            aiGradedScore,
            aiFeedback,
            idempotencyKey,
          }));

        if (!result) {
          return res.status(404).json({
            error: 'Exercise not found or not published.',
            code: 'EXERCISE_NOT_FOUND',
          });
        }

        if (!result.idempotentReplay) {
          void persistStudyGoalProgress({
            uid: req.account!.uid,
            activityType: 'EXERCISE',
            durationMinutes: Math.max(1, Math.round(validated.data.timeSpentSeconds / 60)),
            label: exRow.subjectName ?? 'Practice Exercise',
            skipRecordInsert: true,
          }).catch(() => {});
        }

        return res.json({
          ...result,
          ...(aiUsage
            ? {
                usage: aiUsage,
                idempotentReplay: Boolean(result.idempotentReplay || aiIdempotentReplay),
              }
            : {}),
        });
      } catch (err) {
        return handleAiRouteError(res, err, 'Unable to grade practice answer.', {
          req,
          endpoint,
        });
      }
    }
  );

  app.get('/api/practice/mock-sessions/:sessionId', requireAuth, async (req: AuthRequest, res) => {
    const sessionId = Number(req.params.sessionId);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return res.status(400).json({ error: 'Invalid mock session ID.' });
    }
    try {
      const state = await getMockExamSessionState({
        uid: req.account!.uid,
        sessionId,
      });
      return res.json({ session: state });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to load mock exam session state.'
      );
    }
  });

  app.post('/api/practice/mock-sessions', requireAuth, async (req: AuthRequest, res) => {
    const validated = validateRequestPayload(createMockSessionSchema, req.body ?? {});
    if (!validated.ok) {
      return res.status(400).json({ error: validated.message, code: 'INVALID_MOCK_SESSION' });
    }
    try {
      const session = await createMockExamSession({
        uid: req.account!.uid,
        subjectName: validated.data.subjectName,
        sujetNumber: validated.data.sujetChoice,
        wilayaLabel: validated.data.wilayaLabel,
        plannedDurationSeconds: validated.data.plannedDurationSeconds,
      });
      return res.status(201).json({ session });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to start mock exam session.'
      );
    }
  });

  app.patch(
    '/api/practice/mock-sessions/:sessionId/sujet',
    requireAuth,
    async (req: AuthRequest, res) => {
      const sessionId = Number(req.params.sessionId);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        return res.status(400).json({ error: 'Invalid mock session ID.' });
      }
      const validated = validateRequestPayload(updateMockSessionSujetSchema, req.body ?? {});
      if (!validated.ok) {
        return res.status(400).json({ error: validated.message, code: 'INVALID_SUJET_CHOICE' });
      }
      try {
        const session = await updateMockExamSessionSujet({
          uid: req.account!.uid,
          sessionId,
          sujetNumber: validated.data.sujetChoice,
        });
        return res.json({ session });
      } catch (error) {
        return handleApiRouteError(
          res,
          req,
          error,
          'Unable to update mock session sujet.'
        );
      }
    }
  );

  app.post('/api/practice/mock-attempts', requireAuth, async (req: AuthRequest, res) => {
    const validated = validateRequestPayload(recordMockAttemptSchema, req.body ?? {});
    if (!validated.ok) {
      const isForbiddenGrading = validated.unrecognizedKeys.some((k) =>
        ['score', 'maxscore', 'durationseconds', 'accuracypercent', 'weaktopics'].includes(
          k.toLowerCase()
        )
      );
      if (isForbiddenGrading) {
        void recordAuditLog({
          actorUid: req.account!.uid,
          action: 'FORBIDDEN_MOCK_SCORE_FABRICATION_BLOCKED',
          entityType: 'mock_exam',
          entityId: req.account!.uid,
          metadata: { unrecognizedKeys: validated.unrecognizedKeys },
        });
      }
      return res.status(400).json({
        error: validated.message,
        code: isForbiddenGrading ? 'FORBIDDEN_GRADING_FIELD' : 'INVALID_MOCK_ATTEMPT_PAYLOAD',
      });
    }

    try {
      const idempotencyKey = extractAiIdempotencyKey(req) ?? null;
      const outcome = await recordMockExamAttempt({
        uid: req.account!.uid,
        sessionId: validated.data.sessionId,
        idempotencyKey,
      });

      if (!outcome.idempotentReplay && outcome.gradedExercisesCount > 0) {
        void persistStudyGoalProgress({
          uid: req.account!.uid,
          activityType: 'MOCK_EXAM',
          durationMinutes: Math.max(1, Math.round(outcome.attempt.durationSeconds / 60)),
          label: `Timed Mock · ${outcome.attempt.subjectName}`,
          skipRecordInsert: true,
        }).catch(() => {});
      }

      return res.status(outcome.idempotentReplay ? 200 : 201).json(outcome);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Failed to save mock exam attempt.'
      );
    }
  });

  app.post(
    '/api/practice/hint',
    requireAuth,
    enforceAiBodySizeLimit(AI_TEXT_ONLY_BODY_LIMIT_BYTES, '/api/practice/hint'),
    async (req: AuthRequest, res) => {
      const endpoint = '/api/practice/hint' as const;
      try {
        const rl = await enforceAiRateLimits({
          uid: req.account!.uid,
          ip: extractClientIp(req),
          endpoint,
        });
        setAiRateLimitHeaders(res, rl);

        const validated = validateRequestPayload(practiceHintRequestSchema, req.body ?? {});
        if (!validated.ok) {
          void recordAiSecurityEvent({
            actorUid: req.account!.uid,
            action: 'AI_VALIDATION_REJECTED',
            endpoint,
            ip: extractClientIp(req),
            reason: validated.message,
            metadata: {
              issuePath: validated.issuePath,
              unrecognizedKeys: validated.unrecognizedKeys,
            },
          });
          return res.status(400).json({ error: validated.message, code: 'AI_INVALID_REQUEST' });
        }

        let resolvedPromptText = validated.data.questionPrompt;
        let resolvedSubject = validated.data.subject;
        if (validated.data.exerciseId !== undefined) {
          const pubEx = await getPublicExerciseById(validated.data.exerciseId);
          if (!pubEx) {
            return res.status(404).json({
              error: 'Exercise not found.',
              code: 'EXERCISE_NOT_FOUND',
            });
          }
          resolvedPromptText = `${pubEx.promptText}${pubEx.formulaLatex ? ` $${pubEx.formulaLatex}$` : ''}`;
          resolvedSubject = pubEx.subjectName;
        }

        const cleanPrompt = sanitizeUntrustedPromptText(resolvedPromptText);
        const cleanSubject = sanitizeUntrustedPromptText(resolvedSubject);
        const cleanAttempt = sanitizeUntrustedPromptText(validated.data.userAttempt);

        assertNoPromptInjection([
          { label: 'questionPrompt', value: cleanPrompt },
          { label: 'subject', value: cleanSubject },
          { label: 'userAttempt', value: cleanAttempt },
        ]);

        const nonce = createPromptBoundaryNonce();
        const promptContent = `Give a concise Socratic hint in French + Arabic mathematical terms WITHOUT revealing the final answer letter or final numeric result.
${wrapUntrustedContent('SUBJECT', cleanSubject, nonce)}
${wrapUntrustedContent('QUESTION_PROMPT', cleanPrompt, nonce)}
${wrapUntrustedContent('STUDENT_ATTEMPT', cleanAttempt || 'None yet', nonce)}`;

        const reqAbort = createRequestAbortSignal(req, res);
        let quotaResult;
        try {
          quotaResult = await executeWithAiQuota<z.infer<typeof practiceHintOutputSchema>>({
            uid: req.account!.uid,
            endpoint,
            idempotencyKey: extractAiIdempotencyKey(req),
            signal: reqAbort.signal,
            timeoutMs: GEMINI_TIMEOUT_TEXT_MS,
            requestPayloadForHash: {
              exerciseId: validated.data.exerciseId ?? null,
              questionPrompt: cleanPrompt,
              subject: cleanSubject,
              userAttempt: cleanAttempt,
            },
            modelName: MODEL_NAME,
            metadata: { subject: cleanSubject, exerciseId: validated.data.exerciseId ?? null },
            run: async (ctx) =>
              defaultGeminiConcurrencyLimiter.run(
                req.account!.uid,
                async () => {
                  ctx.assertNotCancelled();
                  const ai = resolveAiClient();
                  const response = await ai.models.generateContent({
                    model: MODEL_NAME,
                    contents: promptContent,
                    config: {
                      abortSignal: ctx.signal,
                      systemInstruction: buildHardenedSystemInstruction(
                        'You are FAHAMNI Practice Hint Engine for Algerian students. Guide the student toward the right theorem or formula without giving away the final answer.',
                        nonce
                      ),
                      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                      responseMimeType: 'application/json',
                      responseSchema: {
                        type: Type.OBJECT,
                        properties: {
                          hint: { type: Type.STRING },
                          keyConcept: { type: Type.STRING },
                          trapToAvoid: { type: Type.STRING },
                        },
                        required: ['hint', 'keyConcept', 'trapToAvoid'],
                      },
                    },
                  });

                  ctx.assertNotCancelled();
                  const parsedHint = parseAndValidateAiJson(response.text, practiceHintOutputSchema, {
                    endpoint,
                  });
                  return {
                    data: parsedHint,
                    tokenEstimate: Math.ceil(
                      (promptContent.length + (response.text?.length ?? 0)) / 4
                    ),
                  };
                },
                ctx.signal
              ),
          });
        } finally {
          reqAbort.cleanup();
        }

        return res.json({
          ...quotaResult.data,
          usage: quotaResult.usage,
          idempotentReplay: quotaResult.idempotentReplay,
        });
      } catch (err) {
        return handleAiRouteError(res, err, 'Failed to generate hint.', { req, endpoint });
      }
    }
  );

  app.post(
    '/api/exam/grade',
    requireAuth,
    enforceAiBodySizeLimit(AI_EXAM_GRADE_BODY_LIMIT_BYTES, '/api/exam/grade'),
    async (req: AuthRequest, res) => {
      const endpoint = '/api/exam/grade' as const;
      try {
        const rl = await enforceAiRateLimits({
          uid: req.account!.uid,
          ip: extractClientIp(req),
          endpoint,
        });
        setAiRateLimitHeaders(res, rl);

        const validated = validateRequestPayload(examGradeRequestSchema, req.body ?? {});
        if (!validated.ok) {
          const isForbiddenGrading = validated.unrecognizedKeys.some((k) =>
            [
              'baremepts',
              'score',
              'maxscore',
              'criteria',
              'gradingcriteria',
              'awarded',
              'questionprompt',
              'exercisetitle',
            ].includes(k.toLowerCase())
          );
          void recordAiSecurityEvent({
            actorUid: req.account!.uid,
            action: isForbiddenGrading
              ? 'AI_FORBIDDEN_GRADING_FIELD_BLOCKED'
              : 'AI_VALIDATION_REJECTED',
            endpoint,
            ip: extractClientIp(req),
            reason: validated.message,
            metadata: {
              issuePath: validated.issuePath,
              unrecognizedKeys: validated.unrecognizedKeys,
            },
          });
          return res.status(400).json({ error: validated.message, code: 'AI_INVALID_REQUEST' });
        }

        const authoritativeExercise = await resolveAuthoritativeExamExercise(
          validated.data.exerciseId
        );
        if (!authoritativeExercise) {
          return res.status(404).json({
            error: 'Official exam exercise not found.',
            code: 'EXERCISE_NOT_FOUND',
          });
        }

        if (validated.data.mockSessionId !== undefined) {
          await verifyMockExamSessionForGrading({
            uid: req.account!.uid,
            sessionId: validated.data.mockSessionId,
            exerciseId: authoritativeExercise.id,
          });
        }

        const cleanAnswer = sanitizeUntrustedPromptText(validated.data.studentAnswer);
        assertNoPromptInjection([{ label: 'studentAnswer', value: cleanAnswer }]);

        const parts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];
        let validatedImage: ReturnType<typeof validateAndDecodeAttachment> | null = null;

        if (validated.data.imageBase64 && validated.data.imageBase64.trim()) {
          validatedImage = validateAndDecodeAttachment({
            rawData: validated.data.imageBase64,
            declaredMime: validated.data.imageMimeType,
            allowedMimes: ALLOWED_IMAGE_MIMES,
          });
          parts.push({
            inlineData: {
              mimeType: validatedImage.canonicalMimeType,
              data: validatedImage.base64Data,
            },
          });
        }

        const nonce = createPromptBoundaryNonce();
        const promptText = `Grade this Algerian student copy strictly using ONEC 0.25 pt increments.
Official Exercise: ${authoritativeExercise.title} (Authoritative Maximum: ${authoritativeExercise.maxScore} pts)
Official Prompt: ${authoritativeExercise.prompt}
Authoritative ONEC Barème Rubric: ${authoritativeExercise.rubricGuidance}
${wrapUntrustedContent(
  'STUDENT_ANSWER_DRAFT',
  cleanAnswer || '[See uploaded handwritten sheet image]',
  nonce
)}`;

        parts.push({ text: promptText });

        const examOutputSchema = createExamGradeOutputSchema(authoritativeExercise.maxScore);

        const reqAbort = createRequestAbortSignal(req, res);
        let quotaResult;
        try {
          quotaResult = await executeWithAiQuota<z.infer<typeof examOutputSchema>>({
            uid: req.account!.uid,
            endpoint,
            idempotencyKey: extractAiIdempotencyKey(req),
            signal: reqAbort.signal,
            timeoutMs: validatedImage ? GEMINI_TIMEOUT_MULTIMODAL_MS : GEMINI_TIMEOUT_TEXT_MS,
            requestPayloadForHash: {
              exerciseId: authoritativeExercise.id,
              studentAnswer: cleanAnswer,
              imageMime: validatedImage?.canonicalMimeType ?? null,
              imageBytes: validatedImage?.byteLength ?? 0,
              imageSha: validatedImage?.sha256Prefix ?? null,
            },
            modelName: MODEL_NAME,
            metadata: {
              exerciseId: authoritativeExercise.id,
              maxScore: authoritativeExercise.maxScore,
              hasImage: Boolean(validatedImage),
            },
            run: async (ctx) =>
              defaultGeminiConcurrencyLimiter.run(
                req.account!.uid,
                async () => {
                  ctx.assertNotCancelled();
                  const ai = resolveAiClient();
                  const response = await ai.models.generateContent({
                    model: MODEL_NAME,
                    contents: { parts },
                    config: {
                      abortSignal: ctx.signal,
                      systemInstruction: buildHardenedSystemInstruction(
                        `You are an official Algerian ONEC BAC examiner AI. Grade student solutions fairly in 0.25-point increments strictly between 0 and ${authoritativeExercise.maxScore} points (maxScore MUST equal ${authoritativeExercise.maxScore}). Identify earned barème criteria whose sum does not exceed ${authoritativeExercise.maxScore}, missing justification steps, and practical advice in French + Arabic/Darija.`,
                        nonce
                      ),
                      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                      responseMimeType: 'application/json',
                      responseSchema: {
                        type: Type.OBJECT,
                        properties: {
                          score: { type: Type.NUMBER },
                          maxScore: { type: Type.NUMBER },
                          criteria: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                label: { type: Type.STRING },
                                awarded: { type: Type.NUMBER },
                                max: { type: Type.NUMBER },
                                comment: { type: Type.STRING },
                              },
                              required: ['label', 'awarded', 'max', 'comment'],
                            },
                          },
                          feedbackDarijaFr: { type: Type.STRING },
                          missingSteps: {
                            type: Type.ARRAY,
                            items: { type: Type.STRING },
                          },
                        },
                        required: [
                          'score',
                          'maxScore',
                          'criteria',
                          'feedbackDarijaFr',
                          'missingSteps',
                        ],
                      },
                    },
                  });

                  ctx.assertNotCancelled();
                  const parsedGrade = parseAndValidateAiJson(response.text, examOutputSchema, {
                    endpoint,
                  });

                  if (validated.data.mockSessionId !== undefined) {
                    await ctx.runPersist((persistSignal) =>
                      upsertMockExamSessionGrade(
                        {
                          uid: req.account!.uid,
                          sessionId: validated.data.mockSessionId!,
                          exerciseId: authoritativeExercise.id,
                          score: parsedGrade.score,
                          maxScore: authoritativeExercise.maxScore,
                          criteria: parsedGrade.criteria,
                          feedback: parsedGrade.feedbackDarijaFr,
                        },
                        { signal: persistSignal }
                      )
                    );
                  }

                  return {
                    data: parsedGrade,
                    tokenEstimate: Math.ceil(
                      (promptText.length + (response.text?.length ?? 0)) / 4
                    ),
                  };
                },
                ctx.signal
              ),
          });
        } finally {
          reqAbort.cleanup();
        }

        if (quotaResult.idempotentReplay && validated.data.mockSessionId !== undefined) {
          await upsertMockExamSessionGrade({
            uid: req.account!.uid,
            sessionId: validated.data.mockSessionId,
            exerciseId: authoritativeExercise.id,
            score: quotaResult.data.score,
            maxScore: authoritativeExercise.maxScore,
            criteria: quotaResult.data.criteria,
            feedback: quotaResult.data.feedbackDarijaFr,
          });
        }

        return res.json({
          ...quotaResult.data,
          usage: quotaResult.usage,
          idempotentReplay: quotaResult.idempotentReplay,
        });
      } catch (err) {
        return handleAiRouteError(res, err, 'Failed to grade student copy.', { req, endpoint });
      }
    }
  );
}
