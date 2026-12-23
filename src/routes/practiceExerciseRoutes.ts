import { ThinkingLevel, Type } from '@google/genai';
import type express from 'express';
import {
  findPracticeAttemptByIdempotencyKey,
  getExerciseById,
  getPublicExerciseById,
  gradeAndPersistExerciseAnswer,
  listPracticeExercises,
  listStudentAttempts,
} from '../db/practice.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import { type DailyAiUsage, executeWithAiQuota } from '../services/aiQuotaService.ts';
import {
  AI_TEXT_ONLY_BODY_LIMIT_BYTES,
  assertNoPromptInjection,
  buildHardenedSystemInstruction,
  createPracticeGradeOutputSchema,
  createPromptBoundaryNonce,
  defaultGeminiConcurrencyLimiter,
  enforceAiBodySizeLimit,
  enforceAiRateLimits,
  extractClientIp,
  GEMINI_TIMEOUT_TEXT_MS,
  parseAndValidateAiJson,
  practiceSubmitAnswerRequestSchema,
  recordAiSecurityEvent,
  sanitizeUntrustedPromptText,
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
import { handleApiRouteError } from './routeErrorHandler.ts';
import type { RouteDependencies } from './tutorAndPracticeRoutes.ts';

export function registerPracticeExerciseRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'resolveAiClient'>
): void {
  const { requireAuth, resolveAiClient } = deps;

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
        const err = validated as { ok: false; message: string; unrecognizedKeys: string[]; issuePath: string };
        const isForbiddenGrading = err.unrecognizedKeys.some((k) =>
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
          reason: err.message,
          metadata: {
            issuePath: err.issuePath,
            unrecognizedKeys: err.unrecognizedKeys,
          },
        });
        return res.status(400).json({ error: err.message, code: 'AI_INVALID_REQUEST' });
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
}
