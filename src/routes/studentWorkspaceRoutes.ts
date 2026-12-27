import express from 'express';
import { z } from 'zod';
import { logger } from '../lib/logger.ts';
import { getStudentAchievements } from '../db/achievements.ts';
import {
  getDailyStudyGoalSnapshot,
  getDailyStudyGoalTrends,
  getStudentDashboardData,
} from '../db/dashboard.ts';
import { uploadAndLinkExamPdf } from '../db/documents.ts';
import {
  getAcademicTaxonomy,
  getExamDetailAndTrackView,
  listExamsForStudent,
  toggleExamBookmark,
  toggleExamFavorite,
  toggleExamMastered,
} from '../db/exams.ts';
import { db } from '../db/index.ts';
import {
  getGlobalLearningStreaksLeaderboard,
  getWeeklyTopStudentsLeaderboard,
} from '../db/leaderboard.ts';
import {
  getLearningWorkspace,
  updateLearningGoals,
  updateLessonProgress,
} from '../db/learning.ts';
import {
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from '../db/notifications.ts';
import { recordTelemetryPerformanceBatch } from '../db/telemetry.ts';
import { and, eq, or } from 'drizzle-orm';
import { performanceTelemetryPayloadSchema, userCustomExamUploadSchema } from './apiSchemas.ts';
import { type AnalyticsTimeframe, getStudentProgressAnalytics } from '../db/progress.ts';
import { auditLogs, branches, exams, subjects } from '../db/schema.ts';
import {
  cancelPendingPayment,
  FinancialError,
  getSubscriptionOverview,
  initiateWalletTopUp,
  requestSubscriptionPlanChange,
  settleVerifiedPaymentEvent,
} from '../db/subscriptions.ts';
import { recordAuditLog } from '../db/users.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  enforceAiRateLimits,
  extractClientIp,
  recordAiSecurityEvent,
  studyCompanionQuerySchema,
  validateRequestPayload,
} from '../services/aiSecurityService.ts';
import { AssessmentError } from '../services/gradingValidation.ts';
import { verifyAndParsePaymentWebhook } from '../services/paymentGateway.ts';
import {
  evaluateAndTriggerPeakStudyReminder,
  getUserPeakStudyWindowInsight,
  sanitizeTzOffsetMinutes,
} from '../services/peakStudyReminderService.ts';
import { generateStudyCompanionRecommendation } from '../services/studyCompanionService.ts';
import {
  broadcastDailyGoalUpdate,
  createDailyStudyTask,
  deleteDailyStudyTask,
  persistStudyGoalProgress,
  registerDailyGoalStream,
  saveDailyStudyGoalConfig,
  toggleDailyStudyTask,
} from '../services/studyGoalService.ts';
import { handleApiRouteError } from './routeErrorHandler.ts';
import {
  createRequestAbortSignal,
  extractAiIdempotencyKey,
  handleAiRouteError,
  isGeminiApiKeyConfigured,
  type RouteDependencies,
  setAiRateLimitHeaders,
} from './aiRouteHelpers.ts';
import {
  changeSubscriptionSchema,
  createDailyTaskSchema,
  dailyGoalConfigSchema,
  evaluateSmartReminderSchema,
  idempotencyKeySchema,
  learningGoalsSchema,
  lessonProgressSchema,
  logStudySessionSchema,
  studyGoalProgressSchema,
  toggleDailyTaskSchema,
  topUpWalletSchema,
} from './apiSchemas.ts';

export function registerStudentDashboardAndExamRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth' | 'aiClientOption'>
): void {
  const { requireAuth, aiClientOption } = deps;

  app.get('/api/catalog/taxonomy', requireAuth, async (req: AuthRequest, res) => {
    try {
      const taxonomy = await getAcademicTaxonomy();
      return res.json(taxonomy);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to load academic taxonomy.');
    }
  });

  app.get('/api/dashboard', requireAuth, async (req: AuthRequest, res) => {
    try {
      const data = await getStudentDashboardData(req.account!);
      return res.json({
        ...data,
        aiConfigured: Boolean(aiClientOption) || isGeminiApiKeyConfigured(),
      });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to load dashboard data.');
    }
  });

  app.get('/api/dashboard/daily-goal', requireAuth, async (req: AuthRequest, res) => {
    try {
      const dailyGoalProgress = await getDailyStudyGoalSnapshot(req.account!.uid);
      return res.json({ dailyGoalProgress });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Failed to load daily study goal progress.'
      );
    }
  });

  app.get('/api/dashboard/daily-goal/trends', requireAuth, async (req: AuthRequest, res) => {
    const parsedDays = z.coerce.number().int().min(7).max(90).default(30).safeParse(req.query.days);
    const days = parsedDays.success ? parsedDays.data : 30;
    try {
      const trends = await getDailyStudyGoalTrends(req.account!.uid, days);
      return res.json(trends);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Failed to load 30-day study goal trends.'
      );
    }
  });

  app.get('/api/achievements', requireAuth, async (req: AuthRequest, res) => {
    try {
      const tzOffsetMinutes = sanitizeTzOffsetMinutes(req.query.tzOffsetMinutes);
      const achievements = await getStudentAchievements(req.account!.uid, tzOffsetMinutes);
      return res.json(achievements);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Failed to load student achievements.'
      );
    }
  });

  app.get('/api/dashboard/leaderboard', requireAuth, async (req: AuthRequest, res) => {
    const queryParsed = z
      .object({
        scope: z.enum(['ALL', 'LEVEL']).default('ALL'),
        sortBy: z.enum(['OVERALL', 'HOURS', 'QUIZZES']).default('OVERALL'),
      })
      .safeParse(req.query);

    const scope = queryParsed.success ? queryParsed.data.scope : 'ALL';
    const sortBy = queryParsed.success ? queryParsed.data.sortBy : 'OVERALL';

    try {
      const leaderboard = await getWeeklyTopStudentsLeaderboard({
        uid: req.account!.uid,
        scope,
        sortBy,
      });
      return res.json(leaderboard);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Failed to load weekly leaderboard.'
      );
    }
  });

  app.get('/api/dashboard/streaks-leaderboard', requireAuth, async (req: AuthRequest, res) => {
    try {
      const payload = await getGlobalLearningStreaksLeaderboard(req.account!.uid);
      return res.json(payload);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Failed to load global learning streaks.'
      );
    }
  });

  app.get('/api/dashboard/study-companion', requireAuth, async (req: AuthRequest, res) => {
    const validatedQuery = validateRequestPayload(studyCompanionQuerySchema, req.query ?? {});
    if (!validatedQuery.ok) {
      const err = validatedQuery as { ok: false; message: string; unrecognizedKeys: string[]; issuePath: string };
      void recordAiSecurityEvent({
        actorUid: req.account!.uid,
        action: 'AI_VALIDATION_REJECTED',
        endpoint: '/api/dashboard/study-companion',
        ip: extractClientIp(req),
        reason: err.message,
        metadata: { issuePath: err.issuePath },
      });
      return res.status(400).json({ error: err.message, code: 'AI_INVALID_REQUEST' });
    }

    const reqAbort = createRequestAbortSignal(req, res);
    try {
      const rl = await enforceAiRateLimits({
        uid: req.account!.uid,
        ip: extractClientIp(req),
        endpoint: '/api/dashboard/study-companion',
      });
      setAiRateLimitHeaders(res, rl);

      const forceRefresh =
        validatedQuery.data.refresh === '1' || validatedQuery.data.refresh === 'true';
      const payload = await generateStudyCompanionRecommendation({
        uid: req.account!.uid,
        forceRefresh,
        idempotencyKey: extractAiIdempotencyKey(req),
        signal: reqAbort.signal,
        aiClient: aiClientOption,
      });
      return res.json(payload);
    } catch (error) {
      if (error instanceof Error && error.message === 'Student profile not found.') {
        return res.status(404).json({ error: error.message });
      }
      return handleAiRouteError(
        res,
        error,
        'Unable to generate Study Companion focus topic.',
        { req, endpoint: '/api/dashboard/study-companion' }
      );
    } finally {
      reqAbort.cleanup();
    }
  });

  app.put('/api/dashboard/daily-goal/config', requireAuth, async (req: AuthRequest, res) => {
    const parsed = dailyGoalConfigSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid daily study goal configuration.',
      });
    }

    try {
      const result = await saveDailyStudyGoalConfig({
        uid: req.account!.uid,
        goalType: parsed.data.goalType,
        targetMinutes: parsed.data.targetMinutes,
        targetExercises: parsed.data.targetExercises,
      });
      return res.json(result);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to save daily study goal configuration.'
      );
    }
  });

  app.get('/api/dashboard/daily-goal/stream', requireAuth, async (req: AuthRequest, res) => {
    const uid = req.account!.uid;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const unregister = registerDailyGoalStream(uid, res);

    try {
      const initialSnapshot = await getDailyStudyGoalSnapshot(uid);
      if (!res.writableEnded) {
        res.write(`event: daily-goal\ndata: ${JSON.stringify(initialSnapshot)}\n\n`);
      }
    } catch {
      // Keep stream alive; client can retry snapshot fetch
    }

    const keepalive = setInterval(() => {
      if (res.writableEnded || res.destroyed) {
        clearInterval(keepalive);
        return;
      }
      res.write(': ping\n\n');
    }, 25000);
    keepalive.unref();

    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(keepalive);
      unregister();
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  app.post('/api/dashboard/study-goal/progress', requireAuth, async (req: AuthRequest, res) => {
    const validated = validateRequestPayload(studyGoalProgressSchema, req.body ?? {});
    if (!validated.ok) {
      const err = validated as { ok: false; message: string; unrecognizedKeys: string[]; issuePath: string };
      const hasForbiddenGrading = err.unrecognizedKeys.some((k) =>
        ['score', 'maxscore', 'accuracypercent', 'masterypercent'].includes(k.toLowerCase())
      );
      if (hasForbiddenGrading) {
        void recordAuditLog({
          actorUid: req.account!.uid,
          action: 'FORBIDDEN_PROGRESS_FABRICATION_BLOCKED',
          entityType: 'study_goal',
          entityId: req.account!.uid,
          metadata: { unrecognizedKeys: err.unrecognizedKeys },
        });
      }
      return res.status(400).json({
        error: err.message,
        code: hasForbiddenGrading ? 'FORBIDDEN_GRADING_FIELD' : 'INVALID_STUDY_GOAL_PAYLOAD',
      });
    }

    try {
      const headerIdempotencyKey =
        typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null;
      const persisted = await persistStudyGoalProgress({
        uid: req.account!.uid,
        activityType: validated.data.activityType,
        durationMinutes: validated.data.durationMinutes,
        label: validated.data.label,
        subjectName: validated.data.subjectName,
        idempotencyKey: headerIdempotencyKey,
      });
      return res.status(201).json(persisted);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to persist study goal progress.'
      );
    }
  });

  app.post('/api/dashboard/study-sessions', requireAuth, async (req: AuthRequest, res) => {
    const parsed = logStudySessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid study session payload.',
      });
    }

    try {
      const headerIdempotencyKey =
        typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : null;
      const persisted = await persistStudyGoalProgress({
        uid: req.account!.uid,
        activityType: 'STUDY_SESSION',
        durationMinutes: parsed.data.durationMinutes,
        label: parsed.data.label,
        idempotencyKey: headerIdempotencyKey,
      });
      return res.status(201).json(persisted);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Unable to save study session.');
    }
  });

  app.post('/api/dashboard/tasks', requireAuth, async (req: AuthRequest, res) => {
    const parsed = createDailyTaskSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid daily study task payload.',
      });
    }

    try {
      const result = await createDailyStudyTask({
        uid: req.account!.uid,
        title: parsed.data.title,
        category: parsed.data.category,
        estimatedMinutes: parsed.data.estimatedMinutes,
      });
      return res.status(201).json(result);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to create daily study task.'
      );
    }
  });

  app.patch('/api/dashboard/tasks/:taskId', requireAuth, async (req: AuthRequest, res) => {
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return res.status(400).json({ error: 'Invalid task id.' });
    }
    const parsed = toggleDailyTaskSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid task update payload.',
      });
    }

    try {
      const result = await toggleDailyStudyTask({
        uid: req.account!.uid,
        taskId,
        isCompleted: parsed.data.isCompleted,
      });
      if (!result) {
        return res.status(404).json({ error: 'Daily study task not found.' });
      }
      return res.json(result);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to update daily study task.'
      );
    }
  });

  app.delete('/api/dashboard/tasks/:taskId', requireAuth, async (req: AuthRequest, res) => {
    const taskId = Number(req.params.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return res.status(400).json({ error: 'Invalid task id.' });
    }

    try {
      const result = await deleteDailyStudyTask({
        uid: req.account!.uid,
        taskId,
      });
      if (!result) {
        return res.status(404).json({ error: 'Daily study task not found.' });
      }
      return res.json(result);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to delete daily study task.'
      );
    }
  });

  app.get('/api/exams', requireAuth, async (req: AuthRequest, res) => {
    try {
      const toOptionalInt = (val: unknown): number | undefined => {
        if (typeof val !== 'string' || !val.trim()) return undefined;
        const n = Number(val);
        return Number.isInteger(n) && n > 0 ? n : undefined;
      };

      const sortVal =
        req.query.sort === 'coeff' || req.query.sort === 'popular' ? req.query.sort : 'newest';

      const items = await listExamsForStudent(req.account!.uid, {
        program: typeof req.query.program === 'string' ? req.query.program : undefined,
        year: toOptionalInt(req.query.year),
        subjectId: toOptionalInt(req.query.subjectId),
        branchId: toOptionalInt(req.query.branchId),
        universityId: toOptionalInt(req.query.universityId),
        facultyId: toOptionalInt(req.query.facultyId),
        departmentId: toOptionalInt(req.query.departmentId),
        specialty: typeof req.query.specialty === 'string' ? req.query.specialty : undefined,
        semester: typeof req.query.semester === 'string' ? req.query.semester : undefined,
        session: typeof req.query.session === 'string' ? req.query.session : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        favoritesOnly: req.query.favoritesOnly === 'true',
        bookmarkedOnly: req.query.bookmarkedOnly === 'true',
        officialOnly: req.query.officialOnly === 'true',
        sort: sortVal,
      });

      return res.json({ exams: items, total: items.length });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to load exams.');
    }
  });

  app.get('/api/exams/:examKey', requireAuth, async (req: AuthRequest, res) => {
    try {
      const examKey = String(req.params.examKey || '').trim();
      if (!examKey || examKey.length > 120) {
        return res.status(400).json({ error: 'Invalid exam identifier.' });
      }
      const detail = await getExamDetailAndTrackView(req.account!.uid, examKey, {
        isAdmin: req.account!.role === 'ADMIN',
      });
      if (!detail) {
        return res.status(404).json({ error: 'Exam not found.' });
      }
      return res.json(detail);
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to load exam details.');
    }
  });

  app.post('/api/exams/:examId/favorite', requireAuth, async (req: AuthRequest, res) => {
    const examId = Number(req.params.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return res.status(400).json({ error: 'Invalid exam ID.' });
    }
    try {
      const isFavorite = await toggleExamFavorite(req.account!.uid, examId);
      if (isFavorite === null) {
        return res.status(404).json({ error: 'Exam not found.' });
      }
      return res.json({ examId, isFavorite });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to update favorite.');
    }
  });

  app.post('/api/exams/:examId/bookmark', requireAuth, async (req: AuthRequest, res) => {
    const examId = Number(req.params.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return res.status(400).json({ error: 'Invalid exam ID.' });
    }
    try {
      const isBookmarked = await toggleExamBookmark(req.account!.uid, examId);
      if (isBookmarked === null) {
        return res.status(404).json({ error: 'Exam not found.' });
      }
      return res.json({ examId, isBookmarked });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to update bookmark.');
    }
  });

  app.post('/api/exams/:examId/master', requireAuth, async (req: AuthRequest, res) => {
    const examId = Number(req.params.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return res.status(400).json({ error: 'Invalid exam ID.' });
    }
    try {
      const isMastered = await toggleExamMastered(req.account!.uid, examId);
      if (isMastered === null) {
        return res.status(404).json({ error: 'Exam not found.' });
      }
      return res.json({ examId, isMastered });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to update mastery status.');
    }
  });

  app.post('/api/exams/custom-upload', requireAuth, async (req: AuthRequest, res) => {
    try {
      const parsed = userCustomExamUploadSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid custom exam upload payload.',
          code: 'INVALID_UPLOAD_PAYLOAD',
        });
      }

      const { title, program, year, subjectName, branchName, examPdfBase64, solutionPdfBase64, visibility } = parsed.data;

      // 1. Resolve or create subject & branch
      const [existingSub] = await db
        .select({ id: subjects.id })
        .from(subjects)
        .where(eq(subjects.name, subjectName))
        .limit(1);

      let subjectId = existingSub?.id;
      if (!subjectId) {
        const subCode = `SUB_${subjectName.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 15)}_${crypto.randomUUID().slice(0, 6)}`;
        const [newSub] = await db
          .insert(subjects)
          .values({
            code: subCode,
            name: subjectName,
            arabicName: subjectName,
            coefficient: 4,
          })
          .returning({ id: subjects.id });
        subjectId = newSub.id;
      }

      let branchId: number | null = null;
      if (branchName) {
        const [existingBranch] = await db
          .select({ id: branches.id })
          .from(branches)
          .where(eq(branches.name, branchName))
          .limit(1);
        if (existingBranch) {
          branchId = existingBranch.id;
        } else {
          const brCode = `BR_${branchName.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 15)}_${crypto.randomUUID().slice(0, 6)}`;
          const [newBranch] = await db
            .insert(branches)
            .values({
              levelId: 1,
              code: brCode,
              name: branchName,
              arabicName: branchName,
            })
            .returning({ id: branches.id });
          branchId = newBranch.id;
        }
      }

      const cleanTitle = title.trim();
      const slugTitle = cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      const slug = `custom-${slugTitle.slice(0, 40)}-${crypto.randomUUID().slice(0, 8)}`;
      const pubStatus = visibility === 'PUBLIC' ? 'PUBLISHED' : 'PRIVATE';

      // 2. Insert new custom exam record
      const [newExam] = await db
        .insert(exams)
        .values({
          slug,
          title: cleanTitle,
          arabicTitle: cleanTitle,
          program,
          year,
          sessionLabel: 'Examen Personnel',
          subjectId,
          branchId,
          coeff: 4,
          durationMinutes: 180,
          difficultyScore: 3,
          difficultyLabel: 'Moyen',
          topicsJson: ['Examen Personnel'],
          source: `Téléversé par ${req.account!.fullName || req.account!.email}`,
          verificationStatus: 'VERIFIED',
          publicationStatus: pubStatus,
        })
        .returning();

      // 3. Upload & Link Sujet PDF
      const sujetLink = await uploadAndLinkExamPdf({
        examId: newExam.id,
        target: 'ORIGINAL_EXAM',
        fileBase64: examPdfBase64,
        originalFilename: `${slugTitle.slice(0, 30)}-sujet.pdf`,
        actorUid: req.account!.uid,
        visibility: visibility === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE',
      });

      let solutionLink = null;
      if (solutionPdfBase64) {
        solutionLink = await uploadAndLinkExamPdf({
          examId: newExam.id,
          target: 'OFFICIAL_SOLUTION',
          fileBase64: solutionPdfBase64,
          originalFilename: `${slugTitle.slice(0, 30)}-corrige.pdf`,
          actorUid: req.account!.uid,
          visibility: visibility === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE',
        });
      }

      void recordAuditLog({
        actorUid: req.account!.uid,
        action: 'USER_UPLOAD_CUSTOM_EXAM',
        entityType: 'exam',
        entityId: String(newExam.id),
        metadata: {
          title: newExam.title,
          slug: newExam.slug,
          hasSolution: Boolean(solutionPdfBase64),
          visibility,
        },
      });

      return res.status(201).json({
        ok: true,
        exam: {
          id: newExam.id,
          slug: newExam.slug,
          title: newExam.title,
          program: newExam.program,
          year: newExam.year,
        },
        sujetDocumentId: sujetLink.document.id,
        solutionDocumentId: solutionLink?.document.id ?? null,
      });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to upload custom exam.');
    }
  });

  app.post('/api/telemetry/performance', express.json({ limit: '64kb' }), async (req, res) => {
    try {
      const rl = await enforceAiRateLimits({
        uid: (req as AuthRequest).account?.uid || `anon-${extractClientIp(req)}`,
        ip: extractClientIp(req),
        endpoint: '/api/telemetry/performance',
      });
      if (!rl.ip.allowed) {
        return res.status(429).json({ error: 'Too many telemetry submissions. Please slow down.' });
      }

      const payloadResult = performanceTelemetryPayloadSchema.safeParse(req.body);
      if (!payloadResult.success) {
        return res.status(400).json({
          error: payloadResult.error.issues[0]?.message || 'Malformed performance telemetry payload.',
        });
      }

      const rows = payloadResult.data.metrics.map((m) => ({
        metricName: m.name,
        metricValue: m.value,
        rating: m.rating,
        routeId: m.routeId ? String(m.routeId).trim().slice(0, 50) : null,
        clientTimestamp: m.timestamp ? new Date(m.timestamp) : new Date(),
      }));

      const recorded = await recordTelemetryPerformanceBatch(rows);
      return res.json({ status: 'ok', recorded });
    } catch (error) {
      return handleApiRouteError(res, req, error, 'Failed to record performance telemetry.');
    }
  });
}

export function registerLearningSubscriptionAndNotificationRoutes(
  app: express.Express,
  deps: Pick<RouteDependencies, 'requireAuth'>
): void {
  const { requireAuth } = deps;

  app.get('/api/progress/analytics', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawTf = typeof req.query.timeframe === 'string' ? req.query.timeframe : 'year';
      const timeframe: AnalyticsTimeframe =
        rawTf === 'week' || rawTf === 'month' || rawTf === 'term2' ? rawTf : 'year';

      const analytics = await getStudentProgressAnalytics(req.account!, timeframe);
      return res.json(analytics);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to compute progress analytics.'
      );
    }
  });

  app.get('/api/learning/workspace', requireAuth, async (req: AuthRequest, res) => {
    try {
      const workspace = await getLearningWorkspace(req.account!);
      return res.json(workspace);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to load learning roadmap.'
      );
    }
  });

  app.post(
    '/api/learning/lessons/:lessonId/progress',
    requireAuth,
    async (req: AuthRequest, res) => {
      const lessonId = Number(req.params.lessonId);
      if (!Number.isInteger(lessonId) || lessonId <= 0) {
        return res.status(400).json({ error: 'Invalid lesson id.' });
      }
      const parsed = lessonProgressSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid lesson progress payload.',
        });
      }

      try {
        const updated = await updateLessonProgress({
          uid: req.account!.uid,
          lessonId,
          status: parsed.data.status,
          studyMinutesDelta: parsed.data.studyMinutesDelta,
        });
        if (!updated) {
          return res.status(404).json({ error: 'Lesson not found.' });
        }
        void persistStudyGoalProgress({
          uid: req.account!.uid,
          activityType: 'LESSON',
          durationMinutes: Math.max(1, parsed.data.studyMinutesDelta ?? 5),
          label: `Lesson #${lessonId}`,
          skipRecordInsert: true,
        }).catch(() => {});
        return res.json({ progress: updated });
      } catch (error) {
        return handleApiRouteError(
          res,
          req,
          error,
          'Unable to update lesson progress.'
        );
      }
    }
  );

  app.put('/api/learning/goals', requireAuth, async (req: AuthRequest, res) => {
    const parsed = learningGoalsSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid learning goals payload.',
      });
    }

    try {
      const updated = await updateLearningGoals({
        uid: req.account!.uid,
        dailyGoalMinutes: parsed.data.dailyGoalMinutes,
        targetGrade: parsed.data.targetGrade,
      });
      if (!updated) {
        return res.status(404).json({ error: 'Student profile not found.' });
      }
      void broadcastDailyGoalUpdate(req.account!.uid);
      return res.json({
        dailyGoalMinutes: updated.dailyGoalMinutes,
        targetGrade: updated.targetGrade,
      });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to update learning goals.'
      );
    }
  });

  app.get('/api/subscriptions/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const overview = await getSubscriptionOverview(req.account!);
      return res.json(overview);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to load subscription data.'
      );
    }
  });

  app.post('/api/subscriptions/change-plan', requireAuth, async (req: AuthRequest, res) => {
    const rawHeaderKey = req.headers['idempotency-key'];
    const headerKey =
      typeof rawHeaderKey === 'string' && rawHeaderKey.trim() ? rawHeaderKey.trim() : undefined;

    if (headerKey !== undefined) {
      const headerParsed = idempotencyKeySchema.safeParse(headerKey);
      if (!headerParsed.success) {
        return res.status(400).json({
          error: headerParsed.error.issues[0]?.message || 'Invalid idempotency key header.',
        });
      }
    }

    const parsed = changeSubscriptionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid subscription change request.',
      });
    }

    const idempotencyKey = headerKey ?? parsed.data.idempotencyKey;

    try {
      const result = await requestSubscriptionPlanChange({
        uid: req.account!.uid,
        planTier: parsed.data.planTier,
        billingCycle: parsed.data.billingCycle,
        paymentMethod: parsed.data.paymentMethod,
        idempotencyKey,
      });
      const statusCode = result.settlementRequired
        ? 202
        : result.idempotentReplay
          ? 200
          : 201;
      return res.status(statusCode).json(result);
    } catch (err) {
      return handleApiRouteError(
        res,
        req,
        err,
        'Unable to process subscription change.'
      );
    }
  });

  app.post('/api/subscriptions/topup', requireAuth, async (req: AuthRequest, res) => {
    const rawHeaderKey = req.headers['idempotency-key'];
    const headerKey =
      typeof rawHeaderKey === 'string' && rawHeaderKey.trim() ? rawHeaderKey.trim() : undefined;

    if (headerKey !== undefined) {
      const headerParsed = idempotencyKeySchema.safeParse(headerKey);
      if (!headerParsed.success) {
        return res.status(400).json({
          error: headerParsed.error.issues[0]?.message || 'Invalid idempotency key header.',
        });
      }
    }

    const parsed = topUpWalletSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid DZD top-up amount or method.',
      });
    }

    const idempotencyKey = headerKey ?? parsed.data.idempotencyKey;

    try {
      const result = await initiateWalletTopUp({
        uid: req.account!.uid,
        amountDzd: parsed.data.amountDzd,
        paymentMethod: parsed.data.paymentMethod,
        idempotencyKey,
      });
      return res.status(result.idempotentReplay ? 200 : 202).json(result);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to initiate wallet top-up.'
      );
    }
  });

  app.post(
    '/api/subscriptions/payments/:referenceCode/cancel',
    requireAuth,
    async (req: AuthRequest, res) => {
      const referenceCode = String(req.params.referenceCode || '').trim();
      if (!referenceCode || referenceCode.length > 120) {
        return res.status(400).json({ error: 'Invalid payment reference code.' });
      }

      try {
        const result = await cancelPendingPayment({
          uid: req.account!.uid,
          referenceCode,
        });
        return res.json(result);
      } catch (error) {
        return handleApiRouteError(
          res,
          req,
          error,
          'Unable to cancel pending payment.'
        );
      }
    }
  );

  app.post('/api/payments/webhook', async (req, res) => {
    const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody;
    const verification = verifyAndParsePaymentWebhook({
      rawBody: rawBody ?? Buffer.alloc(0),
      headers: req.headers,
    });

    if (!verification.ok) {
      const err = verification as { ok: false; statusCode: number; error: string; code: string };
      if (err.statusCode === 401) {
        await db
          .insert(auditLogs)
          .values({
            actorUid: null,
            action: 'WEBHOOK_SIGNATURE_REJECTED',
            entityType: 'payment_webhook',
            entityId: err.code,
            metadata: {
              code: err.code,
              reason: err.error,
              hasChargilySignature: Boolean(req.headers['signature']),
              hasFahamniSignature: Boolean(req.headers['x-fahamni-signature']),
            },
          })
          .catch(() => {});
      }
      return res
        .status(err.statusCode)
        .json({ error: err.error, code: err.code });
    }

    try {
      const outcome = await settleVerifiedPaymentEvent(verification.event);
      if (outcome.outcome === 'CONFLICTING_EVENT_PAYLOAD') {
        return res.status(409).json(outcome);
      }
      if (
        outcome.outcome === 'VERIFICATION_FAILED' ||
        outcome.outcome === 'INVALID_TRANSITION'
      ) {
        return res.status(422).json(outcome);
      }
      if (outcome.outcome === 'NOT_FOUND') {
        return res.status(404).json(outcome);
      }
      return res.status(200).json(outcome);
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to process payment settlement webhook.'
      );
    }
  });

  app.get('/api/notifications', requireAuth, async (req: AuthRequest, res) => {
    try {
      const tzOffsetMinutes = sanitizeTzOffsetMinutes(req.query.tzOffsetMinutes);
      let evalResult = null;
      try {
        evalResult = await evaluateAndTriggerPeakStudyReminder(req.account!.uid, {
          tzOffsetMinutes,
        });
      } catch (evalErr) {
        logger.warn('smart_peak_reminder_skipped', { error: evalErr });
      }
      const data = await listUserNotifications(req.account!.uid);
      return res.json({
        ...data,
        peakWindowInsight: evalResult?.insight ?? null,
        smartReminderTriggered: evalResult?.notificationCreated ?? false,
      });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to fetch notifications.'
      );
    }
  });

  app.get('/api/notifications/peak-window', requireAuth, async (req: AuthRequest, res) => {
    try {
      const tzOffsetMinutes = sanitizeTzOffsetMinutes(req.query.tzOffsetMinutes);
      const insight = await getUserPeakStudyWindowInsight(req.account!.uid, { tzOffsetMinutes });
      if (!insight) {
        return res.status(404).json({ error: 'Student profile not found.' });
      }
      return res.json({ insight });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to analyze peak study window.'
      );
    }
  });

  app.post('/api/notifications/evaluate-smart', requireAuth, async (req: AuthRequest, res) => {
    const parsed = evaluateSmartReminderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res
        .status(400)
        .json({ error: parsed.error.issues[0]?.message || 'Invalid timezone offset.' });
    }
    try {
      const result = await evaluateAndTriggerPeakStudyReminder(req.account!.uid, {
        tzOffsetMinutes: parsed.data.tzOffsetMinutes,
      });
      const list = await listUserNotifications(req.account!.uid);
      return res.json({
        ...result,
        notifications: list.notifications,
        unreadCount: list.unreadCount,
      });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to evaluate smart reminders.'
      );
    }
  });

  app.post('/api/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid notification id.' });
    }
    try {
      const updated = await markNotificationRead(req.account!.uid, id);
      if (!updated) {
        return res.status(404).json({ error: 'Notification not found.' });
      }
      return res.json({ notification: updated });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to update notification.'
      );
    }
  });

  app.post('/api/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
    try {
      await markAllNotificationsRead(req.account!.uid);
      return res.json({ ok: true });
    } catch (error) {
      return handleApiRouteError(
        res,
        req,
        error,
        'Unable to mark notifications read.'
      );
    }
  });
}
