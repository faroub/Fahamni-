import { ThinkingLevel, Type } from '@google/genai';
import type express from 'express';
import type { z } from 'zod';
import {
  createMockExamSession,
  getMockExamSessionState,
  getPublicExerciseById,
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
  recordAiSecurityEvent,
  resolveAuthoritativeExamExercise,
  sanitizeUntrustedPromptText,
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
import { persistStudyGoalProgress } from '../services/studyGoalService.ts';
import {
  createMockSessionSchema,
  recordMockAttemptSchema,
  updateMockSessionSujetSchema,
} from './apiSchemas.ts';
import { handleApiRouteError } from './routeErrorHandler.ts';
import type { RouteDependencies } from './tutorAndPracticeRoutes.ts';

export function registerMockExamSessionRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'resolveAiClient'>
): void {
  const { requireAuth, resolveAiClient } = deps;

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
    const err = validated as { ok: false; message: string; unrecognizedKeys: string[]; issuePath: string };
    return res.status(400).json({ error: err.message, code: 'INVALID_MOCK_SESSION' });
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
        const err = validated as { ok: false; message: string; unrecognizedKeys: string[]; issuePath: string };
        return res.status(400).json({ error: err.message, code: 'INVALID_SUJET_CHOICE' });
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
      const err = validated as { ok: false; message: string; unrecognizedKeys: string[]; issuePath: string };
      const isForbiddenGrading = err.unrecognizedKeys.some((k) =>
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
          metadata: { unrecognizedKeys: err.unrecognizedKeys },
        });
      }
      return res.status(400).json({
        error: err.message,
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
          const err = validated as { ok: false; message: string; unrecognizedKeys: string[]; issuePath: string };
          const isForbiddenGrading = err.unrecognizedKeys.some((k) =>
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
            reason: err.message,
            metadata: {
              issuePath: err.issuePath,
              unrecognizedKeys: err.unrecognizedKeys,
            },
          });
          return res.status(400).json({ error: err.message, code: 'AI_INVALID_REQUEST' });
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
                        required: ['score', 'maxScore', 'criteria', 'feedbackDarijaFr', 'missingSteps'],
                      },
                    },
                  });

                  ctx.assertNotCancelled();
                  const graded = parseAndValidateAiJson(response.text, examOutputSchema, {
                    endpoint,
                  });

                  if (validated.data.mockSessionId !== undefined) {
                    await ctx.runPersist(() =>
                      upsertMockExamSessionGrade({
                        uid: req.account!.uid,
                        sessionId: validated.data.mockSessionId!,
                        exerciseId: authoritativeExercise.id,
                        score: graded.score,
                        maxScore: graded.maxScore,
                        criteria: graded.criteria,
                        feedback: graded.feedbackDarijaFr,
                      })
                    );
                  }

                  return {
                    data: graded,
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

        if (validated.data.mockSessionId !== undefined && !quotaResult.idempotentReplay) {
          await upsertMockExamSessionGrade({
            uid: req.account!.uid,
            sessionId: validated.data.mockSessionId,
            exerciseId: authoritativeExercise.id,
            score: quotaResult.data.score,
            maxScore: quotaResult.data.maxScore,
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
        return handleAiRouteError(res, err, 'Failed to grade exam submission.', {
          req,
          endpoint,
        });
      }
    }
  );
}
