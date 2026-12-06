import { ThinkingLevel, Type } from '@google/genai';
import type express from 'express';
import {
  createMockExamSession,
  findPracticeAttemptByIdempotencyKey,
  getExerciseById,
  getPublicExerciseById,
  gradeAndPersistExerciseAnswer,
  listPracticeExercises,
  listStudentAttempts,
  recordMockExamAttempt,
  updateMockExamSessionSujet,
  upsertMockExamSessionGrade,
  verifyMockExamSessionForGrading,
} from '../db/practice.ts';
import { recordAuditLog } from '../db/users.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import { executeWithAiQuota } from '../services/aiQuotaService.ts';
import {
  AI_EXAM_GRADE_BODY_LIMIT_BYTES,
  AI_TEXT_ONLY_BODY_LIMIT_BYTES,
  ALLOWED_IMAGE_MIMES,
  assertNoPromptInjection,
  buildHardenedSystemInstruction,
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
  validateAndDecodeAttachment,
  validateRequestPayload,
  wrapUntrustedContent,
} from '../services/aiSecurityService.ts';
import { AssessmentError } from '../services/gradingValidation.ts';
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
  createMockSessionSchema,
  recordMockAttemptSchema,
  updateMockSessionSujetSchema,
} from './apiSchemas.ts';

export function registerPracticeRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'resolveAiClient'>
): void {
  const { requireAuth, resolveAiClient } = deps;

  app.get('/api/practice/exercises', requireAuth, async (req: AuthRequest, res) => {
    try {
      const subjectId = typeof req.query.subjectId === 'string' ? Number(req.query.subjectId) : undefined;
      const exerciseType = typeof req.query.exerciseType === 'string' ? req.query.exerciseType : undefined;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;

      const result = await listPracticeExercises({ subjectId, exerciseType, limit });
      return res.json(result);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to list practice exercises.');
    }
  });

  app.get('/api/practice/exercises/:id', requireAuth, async (req: AuthRequest, res) => {
    try {
      const exerciseId = Number(req.params.id);
      if (!Number.isInteger(exerciseId) || exerciseId <= 0) {
        return res.status(400).json({ error: 'Invalid exercise ID.', code: 'INVALID_EXERCISE_ID' });
      }

      const exercise = await getPublicExerciseById(exerciseId);
      if (!exercise) {
        return res.status(404).json({ error: 'Exercise not found.', code: 'EXERCISE_NOT_FOUND' });
      }

      return res.json({ exercise });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to fetch practice exercise.');
    }
  });

  app.post(
    '/api/practice/hint',
    requireAuth,
    enforceAiBodySizeLimit(AI_TEXT_ONLY_BODY_LIMIT_BYTES),
    async (req: AuthRequest, res) => {
      const endpointName = '/api/practice/hint';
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

        const body = validateRequestPayload(practiceHintRequestSchema, req.body);
        const exercise = await getExerciseById(body.exerciseId);

        if (!exercise || !exercise.isPublished) {
          return res.status(404).json({ error: 'Exercise not found.', code: 'EXERCISE_NOT_FOUND' });
        }

        const promptNonce = createPromptBoundaryNonce();
        const systemInstruction = buildHardenedSystemInstruction({
          featureContext: 'Providing socratic hints for practice exercises in Algerian BAC/BEM curriculum',
          userDialect: req.account!.studentProfile.preferredDialect,
          pedagogicStyle: req.account!.studentProfile.pedagogicStyle,
          promptNonce,
        });

        const outputSchema = createPracticeHintResponseSchema();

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
                          `Exercice:\n${exercise.promptText}\n\nDemande d'indice de l'étudiant:\n${body.userQuery || 'Donne-moi un indice sans révéler la réponse finale.'}`,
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
                  maxOutputTokens: 1024,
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

        const hintJson = parseAndValidateAiJson(
          aiExecutionResult.result.text || '',
          practiceHintOutputSchema
        );

        return res.json({
          hint: hintJson,
          usage: aiExecutionResult.quotaSnapshot,
        });
      } catch (error) {
        return handleAiRouteError(res, req, error, 'practice_hint_error');
      }
    }
  );

  app.post(
    '/api/practice/submit-answer',
    requireAuth,
    enforceAiBodySizeLimit(AI_EXAM_GRADE_BODY_LIMIT_BYTES),
    async (req: AuthRequest, res) => {
      const endpointName = '/api/practice/submit-answer';
      const clientIp = extractClientIp(req);
      const idempotencyKey = extractAiIdempotencyKey(req);

      try {
        if (idempotencyKey) {
          const existingAttempt = await findPracticeAttemptByIdempotencyKey(
            req.account!.uid,
            idempotencyKey
          );
          if (existingAttempt) {
            return res.json({
              attempt: existingAttempt,
              idempotentReplay: true,
            });
          }
        }

        const body = validateRequestPayload(practiceSubmitAnswerRequestSchema, req.body);
        const exercise = await getExerciseById(body.exerciseId);

        if (!exercise || !exercise.isPublished) {
          return res.status(404).json({ error: 'Exercise not found.', code: 'EXERCISE_NOT_FOUND' });
        }

        if (exercise.exerciseType === 'MCQ' || exercise.exerciseType === 'TRUE_FALSE') {
          const userSel = (body.userAnswerText || '').trim().toUpperCase();
          const correctSel = (exercise.correctAnswer || '').trim().toUpperCase();
          const isCorrect = userSel === correctSel;
          const scoreAwarded = isCorrect ? exercise.points : 0;

          const gradeResult = await gradeAndPersistExerciseAnswer({
            account: req.account!,
            exercise,
            userAnswerText: body.userAnswerText || '',
            scoreAwarded,
            maxScore: exercise.points,
            feedbackMarkdown: isCorrect
              ? 'Réponse exacte ! Excellent travail.'
              : `Réponse incorrecte. La réponse attendue était : ${exercise.correctAnswer}. ${exercise.explanationSummary}`,
            idempotencyKey,
            timeSpentSeconds: body.timeSpentSeconds,
          });

          return res.json({
            attempt: gradeResult.attempt,
            feedback: {
              isCorrect,
              scoreAwarded,
              maxScore: exercise.points,
              explanationSummary: exercise.explanationSummary,
            },
          });
        }

        // PROBLEM_SOLVING requires AI grading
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

        const promptNonce = createPromptBoundaryNonce();
        const systemInstruction = buildHardenedSystemInstruction({
          featureContext: 'Grading open-ended STEM problem solving exercise in Algerian BAC/BEM curriculum',
          userDialect: req.account!.studentProfile.preferredDialect,
          pedagogicStyle: req.account!.studentProfile.pedagogicStyle,
          promptNonce,
        });

        const outputSchema = createPracticeGradeResponseSchema();

        let decodedAttachment: ReturnType<typeof validateAndDecodeAttachment> | undefined;
        if (body.attachmentBase64 && body.attachmentName) {
          decodedAttachment = validateAndDecodeAttachment(
            body.attachmentBase64,
            body.attachmentName,
            ALLOWED_IMAGE_MIMES
          );
        }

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
                contents: [
                  {
                    role: 'user',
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
                          `Énoncé Exercice (Max ${exercise.points} pts):\n${exercise.promptText}\n\nRéponse Élève:\n${body.userAnswerText || '[Copie manuscrite ci-jointe]'}`,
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
                  temperature: 0.1,
                  maxOutputTokens: 1536,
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

        const gradeJson = parseAndValidateAiJson(
          aiExecutionResult.result.text || '',
          createPracticeGradeOutputSchema(exercise.points)
        );

        const gradeResult = await gradeAndPersistExerciseAnswer({
          account: req.account!,
          exercise,
          userAnswerText: body.userAnswerText || '[Copie manuscrite]',
          scoreAwarded: gradeJson.scoreAwarded,
          maxScore: exercise.points,
          feedbackMarkdown: gradeJson.feedbackSummary,
          idempotencyKey,
          timeSpentSeconds: body.timeSpentSeconds,
        });

        return res.json({
          attempt: gradeResult.attempt,
          feedback: gradeJson,
          usage: aiExecutionResult.quotaSnapshot,
        });
      } catch (error) {
        return handleAiRouteError(res, req, error, 'practice_submit_answer_error');
      }
    }
  );

  app.post(
    '/api/exam/grade',
    requireAuth,
    enforceAiBodySizeLimit(AI_EXAM_GRADE_BODY_LIMIT_BYTES),
    async (req: AuthRequest, res) => {
      const endpointName = '/api/exam/grade';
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

        const body = validateRequestPayload(examGradeRequestSchema, req.body);
        const resolved = await resolveAuthoritativeExamExercise({
          examId: body.examId,
          exerciseIdStr: body.exerciseId,
        });

        if (body.sessionId) {
          await verifyMockExamSessionForGrading(req.account!, body.sessionId);
        }

        const decodedAttachment = validateAndDecodeAttachment(
          body.handwrittenImageBase64,
          body.filename || 'copy_handwritten.png',
          ALLOWED_IMAGE_MIMES
        );

        const promptNonce = createPromptBoundaryNonce();
        const systemInstruction = buildHardenedSystemInstruction({
          featureContext: 'Official Algerian ONEC BAC/BEM exam copy grading with 0.25 pt precision',
          userDialect: req.account!.studentProfile.preferredDialect,
          pedagogicStyle: 'rigorous',
          promptNonce,
        });

        const outputSchema = createExamGradeOutputSchema(resolved.maxPoints);

        const aiExecutionResult = await executeWithAiQuota({
          endpoint: endpointName,
          account: req.account!,
          idempotencyKey,
          units: 1,
          fn: async () => {
            return defaultGeminiConcurrencyLimiter.run(async () => {
              const client = resolveAiClient();
              const abortSignal = createRequestAbortSignal(GEMINI_TIMEOUT_MULTIMODAL_MS);

              return client.models.generateContent({
                model: MODEL_NAME,
                contents: [
                  {
                    role: 'user',
                    parts: [
                      {
                        inlineData: {
                          mimeType: decodedAttachment.mimeType,
                          data: decodedAttachment.buffer.toString('base64'),
                        },
                      },
                      {
                        text: wrapUntrustedContent(
                          `Énoncé Exercice Examen (Max ${resolved.maxPoints} pts):\n${resolved.promptText}\n\nBarème Référence ONEC:\n${resolved.baremeJson ? JSON.stringify(resolved.baremeJson) : 'Barème standard au 0.25 pt'}\n\nÉvalue la copie manuscrite ci-jointe.`,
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
                  temperature: 0.1,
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

        const gradeJson = parseAndValidateAiJson(
          aiExecutionResult.result.text || '',
          createExamGradeOutputSchema(resolved.maxPoints)
        );

        if (body.sessionId) {
          await upsertMockExamSessionGrade({
            account: req.account!,
            sessionId: body.sessionId,
            exerciseId: body.exerciseId,
            scoreAwarded: gradeJson.score,
            maxScore: gradeJson.maxScore,
            feedbackData: gradeJson,
          });
        }

        return res.json({
          grade: gradeJson,
          usage: aiExecutionResult.quotaSnapshot,
        });
      } catch (error) {
        if (error instanceof AssessmentError) {
          return res.status(error.statusCode).json({ error: error.message, code: error.code });
        }
        return handleAiRouteError(res, req, error, 'exam_grade_error');
      }
    }
  );

  app.post('/api/practice/mock-sessions', requireAuth, async (req: AuthRequest, res) => {
    try {
      const body = validateRequestPayload(createMockSessionSchema, req.body);
      const session = await createMockExamSession(req.account!, body);
      return res.status(201).json({ session });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to create mock exam session.');
    }
  });

  app.patch('/api/practice/mock-sessions/:id/sujet', requireAuth, async (req: AuthRequest, res) => {
    try {
      const sessionId = Number(req.params.id);
      if (!Number.isInteger(sessionId) || sessionId <= 0) {
        return res.status(400).json({ error: 'Invalid session ID.', code: 'INVALID_SESSION_ID' });
      }

      const body = validateRequestPayload(updateMockSessionSujetSchema, req.body);
      const session = await updateMockExamSessionSujet(req.account!, sessionId, body.sujetCode);
      return res.json({ session });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to update mock session sujet.');
    }
  });

  app.post('/api/practice/mock-attempts', requireAuth, async (req: AuthRequest, res) => {
    try {
      const body = validateRequestPayload(recordMockAttemptSchema, req.body);
      const attempt = await recordMockExamAttempt(req.account!, body);
      return res.status(201).json({ attempt });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to record mock exam attempt.');
    }
  });

  app.get('/api/practice/attempts', requireAuth, async (req: AuthRequest, res) => {
    try {
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
      const attempts = await listStudentAttempts(req.account!, limit);
      return res.json({ attempts });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to list student attempts.');
    }
  });
}

function createPracticeHintResponseSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      hintTitle: { type: Type.STRING },
      hintBody: { type: Type.STRING },
      keyFormulaLatex: { type: Type.STRING },
      trapWarning: { type: Type.STRING },
    },
    required: ['hintTitle', 'hintBody', 'keyFormulaLatex', 'trapWarning'],
  };
}

function createPracticeGradeResponseSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      isCorrect: { type: Type.BOOLEAN },
      scoreAwarded: { type: Type.NUMBER },
      feedbackSummary: { type: Type.STRING },
      detailedExplanation: { type: Type.STRING },
      missingSteps: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
    },
    required: [
      'isCorrect',
      'scoreAwarded',
      'feedbackSummary',
      'detailedExplanation',
      'missingSteps',
    ],
  };
}
