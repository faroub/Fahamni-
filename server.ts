import 'dotenv/config';
import express from 'express';
import type { Server } from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import {
  type AppRuntimeConfig,
  StartupConfigError,
  validateStartupEnvironment,
} from './src/lib/envConfig.ts';
import type { IdTokenVerifier } from './src/lib/firebase-admin.ts';
import {
  apiAccessLogMiddleware,
  correlationIdMiddleware,
  getCorrelationId,
  logger,
  setMinLogLevel,
} from './src/lib/logger.ts';
import {
  createCorsOriginMiddleware,
  createGlobalErrorHandler,
  createSecurityHeadersMiddleware,
  registerHealthAndReadinessRoutes,
  registerUnmatchedApiAndProductionStaticRoutes,
} from './src/middleware/httpSecurity.ts';
import {
  runWithDistributedSchedulerLock,
  SCHEDULER_INSTANCE_ID,
} from './src/services/schedulerService.ts';
import {
  AuthRequest,
  createRequireAuthMiddleware,
  optionalAuth as defaultOptionalAuth,
  requireAdmin,
  requireAuth as defaultRequireAuth,
  requireSensitiveAdminAction,
} from './src/middleware/auth.ts';
import {
  bootstrapFirstAdministrator,
  completeStudentOnboarding,
  getAdminBootstrapStatus,
  IdentityError,
  recordAuditLog,
  updateStudentProfileData,
} from './src/db/users.ts';
import {
  getAcademicTaxonomy,
  getExamDetailAndTrackView,
  listExamsForStudent,
  toggleExamBookmark,
  toggleExamFavorite,
  toggleExamMastered,
} from './src/db/exams.ts';
import {
  getDailyStudyGoalSnapshot,
  getDailyStudyGoalTrends,
  getStudentDashboardData,
} from './src/db/dashboard.ts';
import { getStudentAchievements } from './src/db/achievements.ts';
import {
  getGlobalLearningStreaksLeaderboard,
  getWeeklyTopStudentsLeaderboard,
} from './src/db/leaderboard.ts';
import {
  broadcastDailyGoalUpdate,
  closeAllDailyGoalStreams,
  createDailyStudyTask,
  deleteDailyStudyTask,
  getActiveDailyGoalStreamCount,
  persistStudyGoalProgress,
  registerDailyGoalStream,
  saveDailyStudyGoalConfig,
  toggleDailyStudyTask,
} from './src/services/studyGoalService.ts';
import {
  evaluateAndTriggerPeakStudyReminder,
  getUserPeakStudyWindowInsight,
  runAutomatedPeakReminderSweep,
  sanitizeTzOffsetMinutes,
} from './src/services/peakStudyReminderService.ts';
import { generateStudyCompanionRecommendation } from './src/services/studyCompanionService.ts';
import { generateTutorConversationPdfBuffer } from './src/services/tutorPdfExportService.ts';
import {
  applyPdfSecurityHeaders,
  deleteDocumentForAdmin,
  DocumentStorageError,
  generateOfficialExamPdfBuffer,
  getDocumentStreamForUser,
  getExamForPdfStream,
  incrementExamDownloadCount,
  listDocumentsForAdmin,
  MAX_PDF_BASE64_CHARS,
  reconcileOrphanedDocumentFiles,
  sanitizePdfFilename,
  uploadAndLinkExamPdf,
} from './src/db/documents.ts';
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
} from './src/db/tutor.ts';
import {
  AiQuotaError,
  AiQuotaExceededError,
  AiRequestTimeoutError,
  DailyAiUsage,
  executeWithAiQuota,
  getAdminAiQuotaOverride,
  reclaimAllExpiredAiReservations,
  upsertAdminAiQuotaOverride,
} from './src/services/aiQuotaService.ts';
import {
  AdminBootstrapRateLimitError,
  AI_EXAM_GRADE_BODY_LIMIT_BYTES,
  AI_TEXT_ONLY_BODY_LIMIT_BYTES,
  AI_TUTOR_SOLVE_BODY_LIMIT_BYTES,
  ALLOWED_IMAGE_MIMES,
  ALLOWED_TUTOR_ATTACHMENT_MIMES,
  AiAttachmentError,
  AiConcurrencyError,
  AiOutputValidationError,
  AiPromptInjectionError,
  AiRateLimitError,
  assertNoPromptInjection,
  buildHardenedSystemInstruction,
  cleanupExpiredRateLimitBuckets,
  createArtifactOutputSchema,
  createExamGradeOutputSchema,
  createPracticeGradeOutputSchema,
  createPromptBoundaryNonce,
  DEFAULT_API_JSON_BODY_LIMIT,
  defaultGeminiConcurrencyLimiter,
  enforceAdminBootstrapRateLimits,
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
  redactSensitiveErrorText,
  resolveAuthoritativeExamExercise,
  sanitizeUntrustedPromptText,
  studyCompanionQuerySchema,
  toSafeAiErrorResponse,
  tutorGenerateArtifactRequestSchema,
  tutorSolveOutputSchema,
  tutorSolveRequestSchema,
  validateAndDecodeAttachment,
  validateRequestPayload,
  wrapUntrustedContent,
} from './src/services/aiSecurityService.ts';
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
} from './src/db/practice.ts';
import { AssessmentError } from './src/services/gradingValidation.ts';
import { AnalyticsTimeframe, getStudentProgressAnalytics } from './src/db/progress.ts';
import {
  getLearningWorkspace,
  updateLearningGoals,
  updateLessonProgress,
} from './src/db/learning.ts';
import {
  cancelPendingPayment,
  FinancialError,
  getSubscriptionOverview,
  initiateWalletTopUp,
  requestSubscriptionPlanChange,
  settleVerifiedPaymentEvent,
} from './src/db/subscriptions.ts';
import { verifyAndParsePaymentWebhook } from './src/services/paymentGateway.ts';
import {
  closeDatabasePool,
  db,
  isDatabaseTransientOrExhaustionError,
} from './src/db/index.ts';
import { auditLogs } from './src/db/schema.ts';
import {
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from './src/db/notifications.ts';
import {
  createBranchByAdmin,
  createCourseByAdmin,
  createExamByAdmin,
  createExerciseByAdmin,
  createLessonByAdmin,
  createSubjectByAdmin,
  createUniversityByAdmin,
  getAdminAnalyticsOverview,
  listAdminContentCatalog,
  updateExamStatusByAdmin,
  updateStudentAccountByAdmin,
} from './src/db/admin.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MODEL_NAME = 'gemini-4-hydrogen';

const logStudySessionSchema = z
  .object({
    durationMinutes: z.number().int().min(1).max(120),
    label: z.string().trim().min(2, 'Session label must be at least 2 characters.').max(120),
  })
  .strict();

const studyGoalProgressSchema = z
  .object({
    activityType: z.enum(['EXERCISE', 'STUDY_SESSION']),
    durationMinutes: z.number().int().min(1).max(120),
    label: z.string().trim().min(2, 'Activity label must be at least 2 characters.').max(120),
    subjectName: z.string().trim().max(80).optional(),
  })
  .strict();

const createDailyTaskSchema = z.object({
  title: z.string().trim().min(2, 'Task title must be at least 2 characters.').max(140),
  category: z.enum(['EXERCISE', 'LESSON', 'STUDY_SESSION', 'EXAM_REVIEW']).default('STUDY_SESSION'),
  estimatedMinutes: z.number().int().min(5).max(180).default(20),
});

const toggleDailyTaskSchema = z.object({
  isCompleted: z.boolean(),
});

const dailyGoalConfigSchema = z.object({
  goalType: z.enum(['TIME', 'EXERCISES']),
  targetMinutes: z.number().int().min(15).max(480),
  targetExercises: z.number().int().min(1).max(50),
});

const PRIVILEGED_ACCOUNT_FIELDS = new Set([
  'role',
  'isadmin',
  'admin',
  'isactive',
  'plantier',
  'creditsdzd',
  'uid',
  'email',
  'permissions',
  'scopes',
  'tokensrevokedat',
  'subscriptionstatus',
]);

function detectPrivilegedProfileFields(body: unknown): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  return Object.keys(body as Record<string, unknown>).filter((key) =>
    PRIVILEGED_ACCOUNT_FIELDS.has(key.toLowerCase())
  );
}

const onboardingSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(120),
    arabicName: z.string().trim().max(120).optional().default(''),
    preferredLang: z.enum(['ar', 'fr', 'en']),
    educationLevel: z.enum(['BEM', 'BAC', 'UNIVERSITY']),
    academicYear: z.string().trim().min(1).max(40),
    branch: z.string().trim().min(2).max(120),
    wilaya: z.string().trim().min(2).max(100),
    lycee: z.string().trim().min(2).max(160),
    dailyGoalMinutes: z.number().int().min(15).max(480),
    targetGrade: z.number().min(10).max(20),
    preferredDialect: z.enum(['mixte', 'french', 'arabic']),
    pedagogicStyle: z.enum(['rigorous', 'socratic', 'concise']),
  })
  .strict();

const profileUpdateSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    arabicName: z.string().trim().max(120).optional(),
    preferredLang: z.enum(['ar', 'fr', 'en']).optional(),
    educationLevel: z.enum(['BEM', 'BAC', 'UNIVERSITY']).optional(),
    academicYear: z.string().trim().min(1).max(40).optional(),
    branch: z.string().trim().min(2).max(120).optional(),
    wilaya: z.string().trim().min(2).max(100).optional(),
    lycee: z.string().trim().min(2).max(160).optional(),
    examCenter: z.string().trim().max(160).optional(),
    matricule: z.string().trim().max(60).optional(),
    phone: z.string().trim().max(40).optional(),
    dailyGoalMinutes: z.number().int().min(15).max(480).optional(),
    targetGrade: z.number().min(10).max(20).optional(),
    preferredDialect: z.enum(['mixte', 'french', 'arabic']).optional(),
    pedagogicStyle: z.enum(['rigorous', 'socratic', 'concise']).optional(),
    autoOcrBareme: z.boolean().optional(),
    darkFormulaMode: z.boolean().optional(),
    notifications: z
      .object({
        onecDates: z.boolean(),
        weeklyAnalytics: z.boolean(),
        ebbinghausReminders: z.boolean(),
        wilayaRankings: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict();

const adminPdfUploadSchema = z
  .object({
    filename: z.string().trim().min(1, 'Filename is required.').max(180),
    fileBase64: z
      .string()
      .min(40, 'PDF payload is missing or empty.')
      .max(MAX_PDF_BASE64_CHARS + 128, 'PDF exceeds the maximum allowed size of 12 MB.'),
    target: z.enum(['ORIGINAL_EXAM', 'OFFICIAL_SOLUTION', 'AI_SOLUTION']),
    visibility: z.enum(['PUBLIC', 'AUTHENTICATED', 'PRIVATE']).optional().default('AUTHENTICATED'),
  })
  .strict();

const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  subjectName: z.string().trim().min(1).max(80).optional(),
  dialect: z.enum(['ar', 'fr', 'en']).optional(),
  tone: z.enum(['socratic', 'direct', 'darija']).optional(),
});

const updateConversationSchema = z.object({
  title: z.string().trim().min(1, 'Title cannot be empty.').max(120).optional(),
  isSaved: z.boolean().optional(),
  subjectName: z.string().trim().min(1).max(80).optional(),
  dialect: z.enum(['ar', 'fr', 'en']).optional(),
  tone: z.enum(['socratic', 'direct', 'darija']).optional(),
});

const feedbackSchema = z.object({
  rating: z.union([z.literal(1), z.literal(-1), z.null()]),
});

const createMockSessionSchema = z
  .object({
    subjectName: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .optional()
      .default('Mathématiques (BAC 3AS)'),
    sujetChoice: z.union([z.literal(1), z.literal(2)]).optional().default(1),
    wilayaLabel: z.string().trim().max(120).optional().default('Alger'),
    plannedDurationSeconds: z
      .number()
      .int()
      .min(300)
      .max(18000)
      .optional()
      .default(3 * 3600 + 30 * 60),
  })
  .strict();

const updateMockSessionSujetSchema = z
  .object({
    sujetChoice: z.union([z.literal(1), z.literal(2)]),
  })
  .strict();

const recordMockAttemptSchema = z
  .object({
    sessionId: z.number().int().positive().max(2_147_483_647),
    idempotencyKey: z
      .string()
      .trim()
      .min(8)
      .max(128)
      .regex(/^[A-Za-z0-9._:-]+$/)
      .optional(),
  })
  .strict();

const lessonProgressSchema = z.object({
  status: z.enum(['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'MASTERED']),
  studyMinutesDelta: z.number().int().min(0).max(60).optional(),
});

const learningGoalsSchema = z.object({
  dailyGoalMinutes: z.number().int().min(15).max(480),
  targetGrade: z.number().min(10).max(20),
});

const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, 'Idempotency key must be at least 8 characters.')
  .max(128, 'Idempotency key must be at most 128 characters.')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency key contains unsupported characters.');

const changeSubscriptionSchema = z
  .object({
    planTier: z.enum(['FREE', 'STUDENT_PRO', 'PREMIUM']),
    billingCycle: z.enum(['MONTHLY', 'YEARLY']),
    paymentMethod: z.enum(['EDAHABIA', 'CIB', 'BARIDIMOB', 'WALLET_DZD', 'FREE_TIER']),
    idempotencyKey: idempotencyKeySchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.planTier !== 'FREE' && data.paymentMethod === 'FREE_TIER') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['paymentMethod'],
        message: 'FREE_TIER cannot be used to authorize a paid subscription plan.',
      });
    }
    if (data.planTier === 'FREE' && data.paymentMethod !== 'FREE_TIER') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['paymentMethod'],
        message: 'Switching to the FREE plan must use paymentMethod FREE_TIER.',
      });
    }
  });

const topUpWalletSchema = z.object({
  amountDzd: z.union([z.literal(500), z.literal(1000), z.literal(2000), z.literal(5000)]),
  paymentMethod: z.enum(['EDAHABIA', 'CIB', 'BARIDIMOB']),
  idempotencyKey: idempotencyKeySchema.optional(),
});

const adminUserPatchSchema = z
  .object({
    role: z.enum(['STUDENT', 'ADMIN']).optional(),
    isActive: z.boolean().optional(),
    planTier: z.enum(['FREE', 'STUDENT_PRO', 'PREMIUM']).optional(),
    reason: z.string().trim().max(240).optional(),
    confirmAction: z.boolean().optional(),
  })
  .strict();

const adminBootstrapSchema = z
  .object({
    bootstrapToken: z.string().trim().min(1, 'Bootstrap token is required.').max(256),
  })
  .strict();

const adminCreateExamSchema = z.object({
  title: z.string().trim().min(3).max(180),
  arabicTitle: z.string().trim().max(180).optional().default(''),
  program: z.enum(['BAC', 'BEM', 'UNIVERSITY']),
  year: z.number().int().min(2008).max(2030),
  sessionLabel: z.string().trim().min(2).max(80).optional().default('Session Normale'),
  subjectId: z.number().int().positive(),
  branchId: z.number().int().positive().nullable().optional(),
  universityId: z.number().int().positive().nullable().optional(),
  coeff: z.number().int().min(1).max(10).optional().default(5),
  durationMinutes: z.number().int().min(30).max(300).optional().default(210),
  source: z.string().trim().min(2).max(160).optional().default('ONEC Algérie'),
  verificationStatus: z.enum(['VERIFIED', 'PENDING', 'AI_ASSISTED']).optional().default('VERIFIED'),
  publicationStatus: z.enum(['PUBLISHED', 'DRAFT', 'ARCHIVED']).optional().default('PUBLISHED'),
});

const adminPatchExamSchema = z.object({
  publicationStatus: z.enum(['PUBLISHED', 'DRAFT', 'ARCHIVED']).optional(),
  verificationStatus: z.enum(['VERIFIED', 'PENDING', 'AI_ASSISTED']).optional(),
});

const adminCreateCourseSchema = z.object({
  title: z.string().trim().min(3).max(180),
  arabicTitle: z.string().trim().max(180).optional().default(''),
  description: z.string().trim().min(5).max(500),
  subjectId: z.number().int().positive(),
  levelId: z.number().int().positive().nullable().optional(),
  estimatedMinutes: z.number().int().min(10).max(300).optional().default(45),
});

const adminCreateLessonSchema = z.object({
  courseId: z.number().int().positive(),
  title: z.string().trim().min(3).max(180),
  arabicTitle: z.string().trim().max(180).optional().default(''),
  contentMarkdown: z.string().trim().min(10).max(6000),
  keyFormulas: z.array(z.string().trim().max(240)).max(8).optional().default([]),
  estimatedMinutes: z.number().int().min(5).max(180).optional().default(20),
});

const adminCreateExerciseSchema = z.object({
  subjectId: z.number().int().positive(),
  exerciseType: z.enum(['MCQ', 'TRUE_FALSE', 'PROBLEM_SOLVING']),
  difficulty: z.string().trim().min(2).max(40).optional().default('Medium'),
  sourceTag: z.string().trim().min(2).max(120).optional().default('BAC ONEC'),
  promptText: z.string().trim().min(8).max(2000),
  formulaLatex: z.string().trim().max(500).optional().default(''),
  options: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(20),
        text: z.string().trim().min(1).max(400),
        latex: z.string().trim().max(400).optional(),
      })
    )
    .max(6)
    .optional()
    .default([]),
  correctAnswer: z.string().trim().min(1).max(600),
  explanationSummary: z.string().trim().min(4).max(2000),
  trapTip: z.string().trim().max(400).optional().default(''),
  points: z.number().min(0.5).max(20).optional().default(2),
});

const adminCreateSubjectSchema = z.object({
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(2).max(120),
  arabicName: z.string().trim().min(2).max(120),
  coefficient: z.number().int().min(1).max(10),
});

const adminCreateBranchSchema = z.object({
  levelId: z.number().int().positive(),
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(2).max(120),
  arabicName: z.string().trim().min(2).max(120),
});

const adminCreateUniversitySchema = z.object({
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(3).max(160),
  arabicName: z.string().trim().min(2).max(160),
  wilaya: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(80),
});

const adminAiQuotaOverrideSchema = z.object({
  overrideDailyLimit: z.number().int().min(1).max(100000).nullable().optional(),
  isUnlimited: z.boolean().optional().default(false),
  reason: z.string().trim().max(300).optional().default(''),
  expiresAtIso: z.string().datetime().nullable().optional(),
});

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractAiIdempotencyKey(req: express.Request): string | undefined {
  const headerVal = req.headers['idempotency-key'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  const bodyKey = (req.body as { idempotencyKey?: unknown } | undefined)?.idempotencyKey;
  if (typeof bodyKey === 'string' && bodyKey.trim()) {
    return bodyKey.trim();
  }
  return undefined;
}

function setAiRateLimitHeaders(
  res: express.Response,
  rl: { user: { limit: number; remaining: number; resetsAtIso: string } }
) {
  res.setHeader('X-RateLimit-Limit', String(rl.user.limit));
  res.setHeader('X-RateLimit-Remaining', String(rl.user.remaining));
  res.setHeader('X-RateLimit-Reset', rl.user.resetsAtIso);
}

function handleAiRouteError(
  res: express.Response,
  err: unknown,
  _fallbackMessage: string,
  context?: { req?: AuthRequest; endpoint?: string }
) {
  const endpoint = context?.endpoint ?? context?.req?.path ?? '/api/ai';
  const uid = context?.req?.account?.uid ?? null;
  const ip = context?.req ? extractClientIp(context.req) : undefined;

  if (isDatabaseTransientOrExhaustionError(err)) {
    const correlationId = getCorrelationId();
    logger.error('ai_route_database_unavailable', {
      endpoint,
      uid,
      error: err,
    });
    res.setHeader('Retry-After', '5');
    return res.status(503).json({
      error: 'Database service is temporarily busy. Please try again shortly.',
      code: 'DATABASE_UNAVAILABLE',
      ...(correlationId ? { correlationId } : {}),
    });
  }

  if (err instanceof AssessmentError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }

  if (err instanceof TutorPersistenceError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }

  if (err instanceof AiPromptInjectionError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_PROMPT_INJECTION_BLOCKED',
      endpoint,
      ip,
      reason: 'Prompt injection pattern detected and blocked',
      metadata: { matchedRules: err.matchedRules },
    });
  } else if (err instanceof AiAttachmentError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action:
        err.code === 'ATTACHMENT_MIME_MISMATCH'
          ? 'AI_MIME_SPOOFING_BLOCKED'
          : 'AI_ATTACHMENT_REJECTED',
      endpoint,
      ip,
      reason: err.code,
      metadata: err.metadata,
    });
  } else if (err instanceof AiConcurrencyError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_CONCURRENCY_REJECTED',
      endpoint,
      ip,
      reason: err.code,
      metadata: err.metadata,
    });
  } else if (err instanceof AiOutputValidationError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_INVALID_OUTPUT_DETECTED',
      endpoint,
      ip,
      reason: 'AI response failed strict schema or numerical range validation',
      metadata: err.metadata,
    });
  } else if (err instanceof AiRequestTimeoutError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_PROVIDER_TIMEOUT',
      endpoint,
      ip,
      reason: 'Gemini call exceeded server timeout',
    });
  } else if (
    !(err instanceof AiQuotaExceededError) &&
    !(err instanceof AiQuotaError) &&
    !(err instanceof AiRateLimitError)
  ) {
    const safeInternalLog = redactSensitiveErrorText(
      err instanceof Error ? err.message : String(err ?? 'Unknown AI error')
    );
    console.error(`[AI Route Error] ${endpoint}:`, safeInternalLog);
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_PROVIDER_ERROR',
      endpoint,
      ip,
      reason: safeInternalLog.slice(0, 200),
    });
  }

  const safeResponse = toSafeAiErrorResponse(err);
  for (const [k, v] of Object.entries(safeResponse.headers)) {
    res.setHeader(k, v);
  }
  return res.status(safeResponse.statusCode).json(safeResponse.body);
}

export interface GeminiModelsClient {
  models: {
    generateContent: (args: any) => Promise<{ text?: string }>;
  };
}

export interface CreateAppOptions {
  runtimeConfig?: AppRuntimeConfig;
  verifyIdToken?: IdTokenVerifier;
  aiClient?: GeminiModelsClient;
  isShuttingDown?: () => boolean;
  mountFrontend?: boolean;
}

export async function createApp(options: CreateAppOptions = {}): Promise<{
  app: express.Express;
  runtimeConfig: AppRuntimeConfig;
}> {
  const runtimeConfig = options.runtimeConfig ?? validateStartupEnvironment();
  setMinLogLevel(runtimeConfig.logLevel);

  const requireAuth = options.verifyIdToken
    ? createRequireAuthMiddleware({ verifyIdToken: options.verifyIdToken })
    : defaultRequireAuth;
  const optionalAuth = options.verifyIdToken
    ? createRequireAuthMiddleware({ verifyIdToken: options.verifyIdToken, optional: true })
    : defaultOptionalAuth;
  const resolveAiClient = (): GeminiModelsClient => options.aiClient ?? getAiClient();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', runtimeConfig.trustProxyHops);

  app.use(correlationIdMiddleware);
  app.use(apiAccessLogMiddleware);
  app.use(createSecurityHeadersMiddleware(runtimeConfig));
  app.use(createCorsOriginMiddleware(runtimeConfig));

  const captureRawBody = (req: express.Request, _res: express.Response, buf: Buffer) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = Buffer.from(buf);
  };

  // Route-scoped JSON body size limits:
  // 1) Admin official PDF archive upload: up to 17 MB (12 MB decoded PDF + Base64 overhead)
  app.use(
    '/api/admin/exams/:examId/upload-pdf',
    express.json({ limit: '17mb', verify: captureRawBody })
  );
  // 2) Multimodal AI Tutor solve (image up to 5 MB or PDF up to 8 MB + Base64 overhead)
  app.use(
    '/api/tutor/solve',
    express.json({ limit: '14mb', verify: captureRawBody })
  );
  // 3) Multimodal AI Exam Grader (handwritten solution image up to 5 MB + Base64 overhead)
  app.use(
    '/api/exam/grade',
    express.json({ limit: '9mb', verify: captureRawBody })
  );
  // 4) Strict default JSON body limit across all other API routes (256 KB)
  app.use(
    express.json({
      limit: DEFAULT_API_JSON_BODY_LIMIT,
      verify: captureRawBody,
    })
  );

  // Safe JSON body-parser error handler (no stack traces or internal body-parser leaks)
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!err) return next();
      const correlationId = getCorrelationId();
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : typeof (err as { statusCode?: unknown })?.statusCode === 'number'
            ? (err as { statusCode: number }).statusCode
            : 500;
      const errType = (err as { type?: unknown })?.type;

      if (errType === 'entity.too.large' || status === 413) {
        void recordAiSecurityEvent({
          actorUid: null,
          action: 'AI_PAYLOAD_TOO_LARGE',
          endpoint: req.path,
          ip: extractClientIp(req),
          reason: 'HTTP JSON request exceeded global body size limit',
        });
        return res.status(413).json({
          error: 'Request payload is too large.',
          code: 'AI_PAYLOAD_TOO_LARGE',
          ...(correlationId ? { correlationId } : {}),
        });
      }
      if (errType === 'entity.parse.failed' || status === 400) {
        return res.status(400).json({
          error: 'Malformed JSON request body.',
          code: 'INVALID_JSON',
          ...(correlationId ? { correlationId } : {}),
        });
      }
      logger.error('unhandled_request_middleware_error', {
        path: req.path,
        method: req.method,
        error: err,
      });
      return res.status(500).json({
        error: 'Internal server error.',
        code: 'INTERNAL_SERVER_ERROR',
        ...(correlationId ? { correlationId } : {}),
      });
    }
  );

  registerHealthAndReadinessRoutes(app, {
    config: runtimeConfig,
    isShuttingDown: () => options.isShuttingDown?.() ?? false,
  });

  // --- Phase 1: Authenticated Account, Onboarding & Profile Routes ---

  app.get('/api/me', requireAuth, (req: AuthRequest, res) => {
    return res.json({ account: req.account });
  });

  app.put('/api/me/onboarding', requireAuth, async (req: AuthRequest, res) => {
    const privilegedAttempt = detectPrivilegedProfileFields(req.body);
    if (privilegedAttempt.length > 0) {
      void recordAuditLog({
        actorUid: req.account!.uid,
        action: 'PRIVILEGE_ESCALATION_ATTEMPT',
        entityType: 'profile',
        entityId: req.account!.uid,
        metadata: {
          endpoint: '/api/me/onboarding',
          attemptedFields: privilegedAttempt,
        },
      });
      return res.status(403).json({
        error: 'Protected account privileges cannot be modified through onboarding.',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      });
    }

    const parsed = onboardingSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid onboarding details.',
      });
    }

    try {
      const updated = await completeStudentOnboarding(req.account!.uid, parsed.data);
      return res.json({ account: updated });
    } catch (error) {
      if (error instanceof IdentityError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message = error instanceof Error ? error.message : 'Failed to save onboarding.';
      return res.status(500).json({ error: message });
    }
  });

  app.put('/api/me/profile', requireAuth, async (req: AuthRequest, res) => {
    const privilegedAttempt = detectPrivilegedProfileFields(req.body);
    if (privilegedAttempt.length > 0) {
      void recordAuditLog({
        actorUid: req.account!.uid,
        action: 'PRIVILEGE_ESCALATION_ATTEMPT',
        entityType: 'profile',
        entityId: req.account!.uid,
        metadata: {
          endpoint: '/api/me/profile',
          attemptedFields: privilegedAttempt,
        },
      });
      return res.status(403).json({
        error: 'Protected account fields cannot be modified through profile settings.',
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
      });
    }

    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid profile fields.',
      });
    }

    try {
      const updated = await updateStudentProfileData(req.account!.uid, parsed.data);
      if (parsed.data.dailyGoalMinutes !== undefined) {
        void broadcastDailyGoalUpdate(req.account!.uid);
      }
      return res.json({ account: updated });
    } catch (error) {
      if (error instanceof IdentityError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message = error instanceof Error ? error.message : 'Failed to update profile.';
      return res.status(500).json({ error: message });
    }
  });

  // Explicit, auditable one-time first-administrator bootstrap endpoints (fail-closed)
  app.get('/api/admin/bootstrap/status', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const status = await getAdminBootstrapStatus();
      return res.json(status);
    } catch (error) {
      console.error('Failed to read admin bootstrap status:', error);
      return res.status(500).json({ error: 'Unable to check administrator bootstrap status.' });
    }
  });

  app.post('/api/admin/bootstrap', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rl = await enforceAdminBootstrapRateLimits({
        uid: req.account!.uid,
        ip: extractClientIp(req),
      });
      setAiRateLimitHeaders(res, rl);
    } catch (error) {
      if (error instanceof AdminBootstrapRateLimitError) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds ?? 300));
        res.setHeader('X-RateLimit-Limit', String(error.limit));
        res.setHeader('X-RateLimit-Remaining', '0');
        res.setHeader('X-RateLimit-Reset', error.resetsAtIso);
        return res.status(429).json({
          error: error.message,
          code: error.code,
          scope: error.scope,
          retryAfterSeconds: error.retryAfterSeconds ?? 300,
          resetsAtIso: error.resetsAtIso,
        });
      }
      throw error;
    }

    const headerToken =
      typeof req.headers['x-admin-bootstrap-token'] === 'string'
        ? req.headers['x-admin-bootstrap-token'].trim()
        : '';
    const rawToken =
      headerToken ||
      (typeof req.body?.bootstrapToken === 'string' ? req.body.bootstrapToken.trim() : '');

    const parsed = adminBootstrapSchema.safeParse({ bootstrapToken: rawToken });
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Bootstrap token is required.',
        code: 'BOOTSTRAP_TOKEN_REQUIRED',
      });
    }

    try {
      const account = await bootstrapFirstAdministrator({
        actorUid: req.account!.uid,
        actorEmail: req.account!.email,
        emailVerified: req.user?.email_verified === true,
        bootstrapToken: parsed.data.bootstrapToken,
      });
      return res.status(200).json({ account, bootstrapped: true });
    } catch (error) {
      if (error instanceof IdentityError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message =
        error instanceof Error ? error.message : 'Unable to complete administrator bootstrap.';
      return res.status(500).json({ error: message });
    }
  });

  // --- Phase 2: Academic Taxonomy, Student Dashboard & Exam Archive ---

  app.get('/api/catalog/taxonomy', requireAuth, async (_req: AuthRequest, res) => {
    try {
      const taxonomy = await getAcademicTaxonomy();
      return res.json(taxonomy);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load academic taxonomy.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/dashboard', requireAuth, async (req: AuthRequest, res) => {
    try {
      const data = await getStudentDashboardData(req.account!);
      return res.json(data);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load dashboard data.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/dashboard/daily-goal', requireAuth, async (req: AuthRequest, res) => {
    try {
      const dailyGoalProgress = await getDailyStudyGoalSnapshot(req.account!.uid);
      return res.json({ dailyGoalProgress });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to load daily study goal progress.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/dashboard/daily-goal/trends', requireAuth, async (req: AuthRequest, res) => {
    const parsedDays = z.coerce.number().int().min(7).max(90).default(30).safeParse(req.query.days);
    const days = parsedDays.success ? parsedDays.data : 30;
    try {
      const trends = await getDailyStudyGoalTrends(req.account!.uid, days);
      return res.json(trends);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to load 30-day study goal trends.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/achievements', requireAuth, async (req: AuthRequest, res) => {
    try {
      const tzOffsetMinutes = sanitizeTzOffsetMinutes(req.query.tzOffsetMinutes);
      const achievements = await getStudentAchievements(req.account!.uid, tzOffsetMinutes);
      return res.json(achievements);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to load student achievements.';
      return res.status(500).json({ error: message });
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
      const message =
        error instanceof Error ? error.message : 'Failed to load weekly leaderboard.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/dashboard/streaks-leaderboard', requireAuth, async (req: AuthRequest, res) => {
    try {
      const payload = await getGlobalLearningStreaksLeaderboard(req.account!.uid);
      return res.json(payload);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Failed to load global learning streaks.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/dashboard/study-companion', requireAuth, async (req: AuthRequest, res) => {
    const validatedQuery = validateRequestPayload(studyCompanionQuerySchema, req.query ?? {});
    if (!validatedQuery.ok) {
      void recordAiSecurityEvent({
        actorUid: req.account!.uid,
        action: 'AI_VALIDATION_REJECTED',
        endpoint: '/api/dashboard/study-companion',
        ip: extractClientIp(req),
        reason: validatedQuery.message,
        metadata: { issuePath: validatedQuery.issuePath },
      });
      return res.status(400).json({ error: validatedQuery.message, code: 'AI_INVALID_REQUEST' });
    }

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
        aiClient: options.aiClient,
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
      const message =
        error instanceof Error ? error.message : 'Unable to save daily study goal configuration.';
      return res.status(500).json({ error: message });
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
      const hasForbiddenGrading = validated.unrecognizedKeys.some((k) =>
        ['score', 'maxscore', 'accuracypercent', 'masterypercent'].includes(k.toLowerCase())
      );
      if (hasForbiddenGrading) {
        void recordAuditLog({
          actorUid: req.account!.uid,
          action: 'FORBIDDEN_PROGRESS_FABRICATION_BLOCKED',
          entityType: 'study_goal',
          entityId: req.account!.uid,
          metadata: { unrecognizedKeys: validated.unrecognizedKeys },
        });
      }
      return res.status(400).json({
        error: validated.message,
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
      if (error instanceof AssessmentError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message =
        error instanceof Error ? error.message : 'Unable to persist study goal progress.';
      return res.status(500).json({ error: message });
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
      if (error instanceof AssessmentError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message = error instanceof Error ? error.message : 'Unable to save study session.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to create daily study task.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to update daily study task.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to delete daily study task.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Failed to load exams.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Failed to load exam details.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Failed to update favorite.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Failed to update bookmark.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Failed to update mastery status.';
      return res.status(500).json({ error: message });
    }
  });

  // --- Phase 3: Real PDF Management, Streaming & Admin Uploads ---

  const pipeConfinedPdfStream = (
    res: express.Response,
    streamFactory: () => NodeJS.ReadableStream
  ) => {
    const stream = streamFactory();
    let clientClosed = false;

    const handleClose = () => {
      clientClosed = true;
      if (!res.writableEnded && 'destroy' in stream && typeof (stream as { destroy?: () => void }).destroy === 'function') {
        (stream as { destroy: () => void }).destroy();
      }
    };

    res.on('close', handleClose);

    stream.on('error', (err) => {
      res.off('close', handleClose);
      if (clientClosed) return;
      console.error('PDF stream error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to stream PDF document.' });
      } else {
        res.destroy(err instanceof Error ? err : undefined);
      }
    });

    stream.on('end', () => {
      res.off('close', handleClose);
    });

    stream.pipe(res);
  };

  app.get('/api/exams/:examKey/pdf', requireAuth, async (req: AuthRequest, res) => {
    try {
      const examKey = String(req.params.examKey || '').trim();
      if (!examKey || examKey.length > 120) {
        return res.status(400).json({ error: 'Invalid exam identifier.' });
      }

      const rawKind = typeof req.query.kind === 'string' ? req.query.kind : 'exam';
      const kind: 'exam' | 'official_solution' | 'ai_solution' =
        rawKind === 'official_solution' || rawKind === 'ai_solution' ? rawKind : 'exam';
      const isDownload = req.query.download === '1' || req.query.download === 'true';

      const detail = await getExamForPdfStream(examKey);
      if (!detail) {
        return res.status(404).json({ error: 'Exam not found.' });
      }

      if (detail.exam.publicationStatus !== 'PUBLISHED' && req.account!.role !== 'ADMIN') {
        return res.status(403).json({ error: 'This exam is not published.' });
      }

      let linkedDocId: number | null = null;
      if (kind === 'exam') {
        linkedDocId = detail.exam.originalDocumentId ?? null;
      } else if (kind === 'official_solution') {
        const officialSol = detail.solutions.find(
          (s) => s.isOfficial || s.solutionType === 'OFFICIAL_MINISTRY'
        );
        linkedDocId = officialSol?.solutionDocumentId ?? null;
      } else {
        const aiSol = detail.solutions.find(
          (s) => !s.isOfficial || s.solutionType === 'AI_GENERATED'
        );
        linkedDocId = aiSol?.solutionDocumentId ?? null;
      }

      if (linkedDocId) {
        const storedStream = await getDocumentStreamForUser(linkedDocId, req.account!);
        if (storedStream) {
          if (isDownload) {
            await incrementExamDownloadCount(detail.exam.id);
          }

          applyPdfSecurityHeaders(res, {
            disposition: isDownload ? 'attachment' : 'inline',
            filename: storedStream.doc.originalFilename,
            contentLength: storedStream.sizeBytes,
            cacheMode: 'no-store',
            pdfSource: 'uploaded',
          });
          return pipeConfinedPdfStream(res, storedStream.createReadStream);
        }
      }

      const pdfBuffer = generateOfficialExamPdfBuffer(detail, kind);
      const downloadFilename = sanitizePdfFilename(`${detail.exam.slug}-${kind}.pdf`);

      if (isDownload) {
        await incrementExamDownloadCount(detail.exam.id);
      }

      applyPdfSecurityHeaders(res, {
        disposition: isDownload ? 'attachment' : 'inline',
        filename: downloadFilename,
        contentLength: pdfBuffer.length,
        cacheMode: 'no-store',
        pdfSource: 'generated',
      });
      return res.send(pdfBuffer);
    } catch (error) {
      if (error instanceof DocumentStorageError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const status =
        error instanceof Error && (error as Error & { statusCode?: number }).statusCode === 403
          ? 403
          : 500;
      const message = error instanceof Error ? error.message : 'Unable to stream exam PDF.';
      return res.status(status).json({ error: message });
    }
  });

  app.get('/api/documents/:docId', optionalAuth, async (req: AuthRequest, res) => {
    const docId = Number(req.params.docId);
    if (!Number.isInteger(docId) || docId <= 0) {
      return res.status(400).json({ error: 'Invalid document ID.' });
    }

    try {
      const result = await getDocumentStreamForUser(docId, req.account ?? null);
      if (!result) {
        return res.status(404).json({ error: 'Document not found.' });
      }

      const isDownload = req.query.download === '1' || req.query.download === 'true';

      applyPdfSecurityHeaders(res, {
        disposition: isDownload ? 'attachment' : 'inline',
        filename: result.doc.originalFilename,
        contentLength: result.sizeBytes,
        cacheMode: result.cacheMode,
      });
      return pipeConfinedPdfStream(res, result.createReadStream);
    } catch (error) {
      if (error instanceof DocumentStorageError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const status =
        error instanceof Error && (error as Error & { statusCode?: number }).statusCode === 403
          ? 403
          : 500;
      const message = error instanceof Error ? error.message : 'Unable to retrieve document.';
      return res.status(status).json({ error: message });
    }
  });

  app.post(
    '/api/admin/exams/:examId/upload-pdf',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_UPLOAD_EXAM_PDF'),
    async (req: AuthRequest, res) => {
      const examId = Number(req.params.examId);
      if (!Number.isInteger(examId) || examId <= 0) {
        return res.status(400).json({ error: 'Invalid exam ID.' });
      }

      const parsed = adminPdfUploadSchema.safeParse(req.body);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        const isTooBig =
          firstIssue?.code === 'too_big' && firstIssue.path?.includes('fileBase64');
        return res.status(isTooBig ? 413 : 400).json({
          error: firstIssue?.message || 'Invalid PDF upload payload.',
        });
      }

      try {
        const headerIdempotencyKey =
          typeof req.headers['idempotency-key'] === 'string'
            ? req.headers['idempotency-key']
            : null;
        const { document: doc, link, idempotentReplay } = await uploadAndLinkExamPdf({
          examId,
          target: parsed.data.target,
          fileBase64: parsed.data.fileBase64,
          originalFilename: parsed.data.filename,
          actorUid: req.account!.uid,
          visibility: parsed.data.visibility,
          idempotencyKey: headerIdempotencyKey,
        });

        return res.status(idempotentReplay ? 200 : 201).json({
          document: {
            id: doc.id,
            originalFilename: doc.originalFilename,
            sizeBytes: doc.sizeBytes,
            sha256Prefix: doc.sha256Checksum.slice(0, 12),
            visibility: doc.visibility,
            createdAt: doc.createdAt,
          },
          link,
          idempotentReplay,
        });
      } catch (error) {
        if (error instanceof DocumentStorageError) {
          if (error.statusCode === 400 || error.statusCode === 413) {
            void recordAuditLog({
              actorUid: req.account!.uid,
              action: 'ADMIN_UPLOAD_PDF_REJECTED',
              entityType: 'exam_document',
              entityId: String(examId),
              metadata: {
                code: error.code,
                reason: error.message,
                filename: sanitizePdfFilename(parsed.data.filename),
              },
            });
          }
          return res.status(error.statusCode).json({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Failed to upload PDF.';
        return res.status(500).json({ error: message });
      }
    }
  );

  app.get('/api/admin/documents', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      const data = await listDocumentsForAdmin();
      return res.json(data);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load admin documents.';
      return res.status(500).json({ error: message });
    }
  });

  app.post(
    '/api/admin/documents/reconcile',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_RECONCILE_DOCUMENTS'),
    async (req: AuthRequest, res) => {
      try {
        const result = await reconcileOrphanedDocumentFiles({
          gracePeriodMs: 0,
          actorUid: req.account!.uid,
        });
        return res.json(result);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unable to reconcile document storage.';
        return res.status(500).json({ error: message });
      }
    }
  );

  app.delete(
    '/api/admin/documents/:docId',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_DELETE_DOCUMENT'),
    async (req: AuthRequest, res) => {
      const docId = Number(req.params.docId);
      if (!Number.isInteger(docId) || docId <= 0) {
        return res.status(400).json({ error: 'Invalid document ID.' });
      }

      try {
        const deleted = await deleteDocumentForAdmin(docId, req.account!.uid);
        if (!deleted) {
          return res.status(404).json({ error: 'Document not found.' });
        }
        return res.json({ deleted: true, docId });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to delete document.';
        return res.status(500).json({ error: message });
      }
    }
  );

  // --- Phase 7: Full Administrator Dashboard RBAC Endpoints ---

  app.get('/api/admin/overview', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      const overview = await getAdminAnalyticsOverview();
      return res.json(overview);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load administrator overview.';
      return res.status(500).json({ error: message });
    }
  });

  app.patch(
    '/api/admin/users/:uid',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_UPDATE_USER_ACCOUNT'),
    async (req: AuthRequest, res) => {
      const targetUid = String(req.params.uid || '').trim();
      if (!targetUid || targetUid.length > 128) {
        return res.status(400).json({ error: 'Invalid user uid.' });
      }
      const parsed = adminUserPatchSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid user update payload.',
        });
      }
      try {
        const result = await updateStudentAccountByAdmin({
          actorUid: req.account!.uid,
          targetUid,
          role: parsed.data.role,
          isActive: parsed.data.isActive,
          planTier: parsed.data.planTier,
          reason: parsed.data.reason,
        });
        if (!result) return res.status(404).json({ error: 'User not found.' });
        return res.json(result);
      } catch (err) {
        const typedErr = err as Error & { statusCode?: number; code?: string };
        if (typedErr instanceof Error && typedErr.statusCode && typedErr.statusCode >= 400 && typedErr.statusCode < 500) {
          return res.status(typedErr.statusCode).json({
            error: typedErr.message,
            ...(typedErr.code ? { code: typedErr.code } : {}),
          });
        }
        const message = err instanceof Error ? err.message : 'Unable to update user.';
        return res.status(500).json({ error: message });
      }
    }
  );

  app.get(
    '/api/admin/users/:uid/ai-quota-override',
    requireAuth,
    requireAdmin,
    async (req: AuthRequest, res) => {
      const targetUid = String(req.params.uid || '').trim();
      if (!targetUid || targetUid.length > 128) {
        return res.status(400).json({ error: 'Invalid user uid.' });
      }
      try {
        const result = await getAdminAiQuotaOverride(targetUid);
        return res.json(result);
      } catch (err) {
        return handleAiRouteError(res, err, 'Unable to load AI quota override.');
      }
    }
  );

  app.put(
    '/api/admin/users/:uid/ai-quota-override',
    requireAuth,
    requireAdmin,
    requireSensitiveAdminAction('ADMIN_UPDATE_AI_QUOTA_OVERRIDE'),
    async (req: AuthRequest, res) => {
      const targetUid = String(req.params.uid || '').trim();
      if (!targetUid || targetUid.length > 128) {
        return res.status(400).json({ error: 'Invalid user uid.' });
      }
      const parsed = adminAiQuotaOverrideSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid AI quota override payload.',
        });
      }
      try {
        const result = await upsertAdminAiQuotaOverride({
          actorUid: req.account!.uid,
          targetUid,
          overrideDailyLimit: parsed.data.overrideDailyLimit ?? null,
          isUnlimited: parsed.data.isUnlimited,
          reason: parsed.data.reason,
          expiresAt: parsed.data.expiresAtIso ? new Date(parsed.data.expiresAtIso) : null,
        });
        return res.json(result);
      } catch (err) {
        return handleAiRouteError(res, err, 'Unable to update AI quota override.');
      }
    }
  );

  app.get('/api/admin/content', requireAuth, requireAdmin, async (_req: AuthRequest, res) => {
    try {
      const catalog = await listAdminContentCatalog();
      return res.json(catalog);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load content catalog.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/exams', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateExamSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid exam payload.',
      });
    }
    try {
      const created = await createExamByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ exam: created });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to create exam.';
      return res.status(500).json({ error: message });
    }
  });

  app.patch('/api/admin/exams/:examId', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const examId = Number(req.params.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return res.status(400).json({ error: 'Invalid exam id.' });
    }
    const parsed = adminPatchExamSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid exam update payload.',
      });
    }
    try {
      const updated = await updateExamStatusByAdmin({
        actorUid: req.account!.uid,
        examId,
        ...parsed.data,
      });
      if (!updated) return res.status(404).json({ error: 'Exam not found.' });
      return res.json({ exam: updated });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to update exam.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/courses', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateCourseSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid course payload.',
      });
    }
    try {
      const created = await createCourseByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ course: created });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to create course.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/lessons', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateLessonSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid lesson payload.',
      });
    }
    try {
      const created = await createLessonByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ lesson: created });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to create lesson.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/exercises', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateExerciseSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid exercise payload.',
      });
    }
    try {
      const created = await createExerciseByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ exercise: created });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to create exercise.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/admin/subjects', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateSubjectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid subject payload.',
      });
    }
    try {
      const created = await createSubjectByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ subject: created });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to create subject.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/admin/branches', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateBranchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid branch payload.',
      });
    }
    try {
      const created = await createBranchByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ branch: created });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to create branch.';
      return res.status(400).json({ error: message });
    }
  });

  app.post('/api/admin/universities', requireAuth, requireAdmin, async (req: AuthRequest, res) => {
    const parsed = adminCreateUniversitySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid university payload.',
      });
    }
    try {
      const created = await createUniversityByAdmin({
        actorUid: req.account!.uid,
        ...parsed.data,
      });
      return res.status(201).json({ university: created });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to create university.';
      return res.status(400).json({ error: message });
    }
  });

  // --- Phase 4: Persistent Gemini AI Tutor, Conversations CRUD, Feedback, Quota & Generators ---

  app.get('/api/tutor/usage', requireAuth, async (req: AuthRequest, res) => {
    try {
      const usage = await getDailyAiUsage(req.account!);
      return res.json({ usage });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to fetch AI usage.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to load conversations.';
      return res.status(500).json({ error: message });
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
      if (error instanceof TutorPersistenceError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message = error instanceof Error ? error.message : 'Unable to create conversation.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to load conversation.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/tutor/conversations/:id/export-pdf', requireAuth, async (req: AuthRequest, res) => {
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
      const message = error instanceof Error ? error.message : 'Unable to export conversation as PDF.';
      return res.status(500).json({ error: message });
    }
  });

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
      const message = error instanceof Error ? error.message : 'Unable to update conversation.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to delete conversation.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/tutor/messages/:messageId/feedback', requireAuth, async (req: AuthRequest, res) => {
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
      const message = error instanceof Error ? error.message : 'Unable to save feedback.';
      return res.status(500).json({ error: message });
    }
  });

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

        // Enforce conversation ownership and message ceiling BEFORE invoking Gemini
        // so unauthorized conversation IDs or full threads never consume AI quota.
        let effectiveHistory = history;
        if (conversationId) {
          await assertConversationWritable(req.account!.uid, conversationId);
          // Prefer server-side bounded recent context (last 6 messages) over full client history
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

        // Strictly validate Base64, real binary file signatures, and decoded size BEFORE reserving quota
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

        const idempotencyKey = extractAiIdempotencyKey(req);
        const quotaResult = await executeWithAiQuota<{
          parsed: z.infer<typeof tutorSolveOutputSchema>;
          tokenEstimate: number;
        }>({
          uid: req.account!.uid,
          endpoint,
          idempotencyKey,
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
          run: async () =>
            defaultGeminiConcurrencyLimiter.run(req.account!.uid, async () => {
              const ai = resolveAiClient();
              const response = await ai.models.generateContent({
                model: MODEL_NAME,
                contents: { parts },
                config: {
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

              const parsed = parseAndValidateAiJson(response.text, tutorSolveOutputSchema, {
                endpoint,
              });
              const tokenEstimate = Math.ceil(
                (promptText.length + (response.text?.length ?? 0)) / 4
              );
              return { data: { parsed, tokenEstimate }, tokenEstimate };
            }),
        });

        const parsed = quotaResult.data.parsed;
        let persisted: {
          conversationId: number;
          userMessageId: number;
          assistantMessageId: number;
          conversationTitle: string;
          messageCount: number;
        } | null = null;

        // Always persist with unified idempotencyKey when conversationId is provided —
        // idempotent retries return the exact existing message pair without duplicating,
        // and interrupted post-Gemini writes recover cleanly on retry.
        if (conversationId) {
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
            };
          }
        }

        return res.json({
          ...parsed,
          persisted,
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

        const validated = validateRequestPayload(tutorGenerateArtifactRequestSchema, req.body ?? {});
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
        const quotaResult = await executeWithAiQuota<{
          artifact: Record<string, unknown>;
          tokenEstimate: number;
        }>({
          uid: req.account!.uid,
          endpoint,
          idempotencyKey,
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
          run: async () =>
            defaultGeminiConcurrencyLimiter.run(req.account!.uid, async () => {
              const ai = resolveAiClient();
              const response = await ai.models.generateContent({
                model: MODEL_NAME,
                contents: prompt,
                config: {
                  systemInstruction: buildHardenedSystemInstruction(
                    'You are FAHAMNI AI Educational Generator for Algerian students. Produce rigorous, curriculum-accurate structured study materials.',
                    nonce
                  ),
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                  responseMimeType: 'application/json',
                  responseSchema,
                },
              });

              const artifact = parseAndValidateAiJson(response.text, outputSchema, {
                endpoint,
              }) as Record<string, unknown>;
              const tokenEstimate = Math.ceil((prompt.length + (response.text?.length ?? 0)) / 4);
              return { data: { artifact, tokenEstimate }, tokenEstimate };
            }),
        });

        const artifact = quotaResult.data.artifact;
        let persisted = null;
        if (conversationId) {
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

  // --- Phase 5: Practice Center (MCQ / True-False / Problem-Solving / Mock) & My Progress Analytics ---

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
      const message = error instanceof Error ? error.message : 'Unable to load practice exercises.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to load practice exercise.';
      return res.status(500).json({ error: message });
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
          ['score', 'maxscore', 'aigradedscore', 'aifeedback', 'points', 'iscorrect', 'criteria'].includes(
            k.toLowerCase()
          )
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

        // Pre-Gemini idempotency check prevents duplicate grading calls and catches
        // cross-exercise idempotency key reuse before burning AI quota.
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

        // Enforces isPublished === true by default
        const exRow = await getExerciseById(validated.data.exerciseId);
        if (!exRow) {
          return res.status(404).json({ error: 'Exercise not found.', code: 'EXERCISE_NOT_FOUND' });
        }

        const cleanAnswer = sanitizeUntrustedPromptText(validated.data.answer);
        let aiGradedScore: number | undefined;
        let aiFeedback: string | undefined;
        let aiUsage: DailyAiUsage | undefined;
        let aiIdempotentReplay = false;

        // Enforce rate limits, prompt protection, concurrency & centralized AI quota ONLY when AI grading is invoked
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

          const quotaResult = await executeWithAiQuota<{ score: number; feedback: string }>({
            uid: req.account!.uid,
            endpoint,
            idempotencyKey: idempotencyKey ?? undefined,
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
            run: async () =>
              defaultGeminiConcurrencyLimiter.run(req.account!.uid, async () => {
                const ai = resolveAiClient();
                const gradeResp = await ai.models.generateContent({
                  model: MODEL_NAME,
                  contents: gradingPrompt,
                  config: {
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
                const graded = parseAndValidateAiJson(gradeResp.text, gradeOutputSchema, {
                  endpoint,
                });
                return {
                  data: graded,
                  tokenEstimate: Math.ceil(
                    (gradingPrompt.length + (gradeResp.text?.length ?? 0)) / 4
                  ),
                };
              }),
          });

          aiGradedScore = quotaResult.data.score;
          aiFeedback = quotaResult.data.feedback;
          aiUsage = quotaResult.usage;
          aiIdempotentReplay = quotaResult.idempotentReplay;
        }

        const result = await gradeAndPersistExerciseAnswer({
          uid: req.account!.uid,
          exerciseId: validated.data.exerciseId,
          submittedAnswer: cleanAnswer,
          timeSpentSeconds: validated.data.timeSpentSeconds,
          aiGradedScore,
          aiFeedback,
          idempotencyKey,
        });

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
            ? { usage: aiUsage, idempotentReplay: Boolean(result.idempotentReplay || aiIdempotentReplay) }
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
      if (error instanceof AssessmentError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message = error instanceof Error ? error.message : 'Unable to start mock exam session.';
      return res.status(500).json({ error: message });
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
        if (error instanceof AssessmentError) {
          return res.status(error.statusCode).json({ error: error.message, code: error.code });
        }
        const message = error instanceof Error ? error.message : 'Unable to update mock session sujet.';
        return res.status(500).json({ error: message });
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
      if (error instanceof AssessmentError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message = error instanceof Error ? error.message : 'Failed to save mock exam attempt.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/progress/analytics', requireAuth, async (req: AuthRequest, res) => {
    try {
      const rawTf = typeof req.query.timeframe === 'string' ? req.query.timeframe : 'year';
      const timeframe: AnalyticsTimeframe =
        rawTf === 'week' || rawTf === 'month' || rawTf === 'term2' ? rawTf : 'year';

      const analytics = await getStudentProgressAnalytics(req.account!, timeframe);
      return res.json(analytics);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to compute progress analytics.';
      return res.status(500).json({ error: message });
    }
  });

  // --- Phase 6: My Learning Paths & Lessons, Subscriptions (DZD) & Payments, Notifications ---

  app.get('/api/learning/workspace', requireAuth, async (req: AuthRequest, res) => {
    try {
      const workspace = await getLearningWorkspace(req.account!);
      return res.json(workspace);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load learning roadmap.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/learning/lessons/:lessonId/progress', requireAuth, async (req: AuthRequest, res) => {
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
      const message = error instanceof Error ? error.message : 'Unable to update lesson progress.';
      return res.status(500).json({ error: message });
    }
  });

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
      const message = error instanceof Error ? error.message : 'Unable to update learning goals.';
      return res.status(500).json({ error: message });
    }
  });

  app.get('/api/subscriptions/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const overview = await getSubscriptionOverview(req.account!);
      return res.json(overview);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load subscription data.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/subscriptions/change-plan', requireAuth, async (req: AuthRequest, res) => {
    const parsed = changeSubscriptionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid subscription change request.',
      });
    }

    const headerKey =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : undefined;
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
      if (err instanceof FinancialError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      if (err instanceof Error && (err as Error & { statusCode?: number }).statusCode) {
        return res
          .status((err as Error & { statusCode?: number }).statusCode!)
          .json({ error: err.message });
      }
      const message = err instanceof Error ? err.message : 'Unable to process subscription change.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/subscriptions/topup', requireAuth, async (req: AuthRequest, res) => {
    const parsed = topUpWalletSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid DZD top-up amount or method.',
      });
    }

    const headerKey =
      typeof req.headers['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : undefined;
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
      if (error instanceof FinancialError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const message = error instanceof Error ? error.message : 'Unable to initiate wallet top-up.';
      return res.status(500).json({ error: message });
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
        if (error instanceof FinancialError) {
          return res.status(error.statusCode).json({ error: error.message, code: error.code });
        }
        const message =
          error instanceof Error ? error.message : 'Unable to cancel pending payment.';
        return res.status(500).json({ error: message });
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
      if (verification.statusCode === 401) {
        await db
          .insert(auditLogs)
          .values({
            actorUid: null,
            action: 'WEBHOOK_SIGNATURE_REJECTED',
            entityType: 'payment_webhook',
            entityId: verification.code,
            metadata: {
              code: verification.code,
              reason: verification.error,
              hasChargilySignature: Boolean(req.headers['signature']),
              hasFahamniSignature: Boolean(req.headers['x-fahamni-signature']),
            },
          })
          .catch(() => {});
      }
      return res
        .status(verification.statusCode)
        .json({ error: verification.error, code: verification.code });
    }

    try {
      const outcome = await settleVerifiedPaymentEvent(verification.event);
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
      if (error instanceof FinancialError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      console.error('Error processing verified payment webhook:', error);
      return res.status(500).json({ error: 'Unable to process payment settlement webhook.' });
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
        console.warn('Smart peak reminder evaluation skipped:', evalErr);
      }
      const data = await listUserNotifications(req.account!.uid);
      return res.json({
        ...data,
        peakWindowInsight: evalResult?.insight ?? null,
        smartReminderTriggered: evalResult?.notificationCreated ?? false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to fetch notifications.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to analyze peak study window.';
      return res.status(500).json({ error: message });
    }
  });

  const evaluateSmartReminderSchema = z.object({
    tzOffsetMinutes: z.number().int().min(-720).max(840).optional(),
  });

  app.post('/api/notifications/evaluate-smart', requireAuth, async (req: AuthRequest, res) => {
    const parsed = evaluateSmartReminderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid timezone offset.' });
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
      const message = error instanceof Error ? error.message : 'Unable to evaluate smart reminders.';
      return res.status(500).json({ error: message });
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
      const message = error instanceof Error ? error.message : 'Unable to update notification.';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
    try {
      await markAllNotificationsRead(req.account!.uid);
      return res.json({ ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to mark notifications read.';
      return res.status(500).json({ error: message });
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

        // If an exerciseId is supplied, resolve the authoritative published prompt
        // server-side (and reject unpublished exercises) WITHOUT including correctAnswer.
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

        const quotaResult = await executeWithAiQuota<z.infer<typeof practiceHintOutputSchema>>({
          uid: req.account!.uid,
          endpoint,
          idempotencyKey: extractAiIdempotencyKey(req),
          timeoutMs: GEMINI_TIMEOUT_TEXT_MS,
          requestPayloadForHash: {
            exerciseId: validated.data.exerciseId ?? null,
            questionPrompt: cleanPrompt,
            subject: cleanSubject,
            userAttempt: cleanAttempt,
          },
          modelName: MODEL_NAME,
          metadata: { subject: cleanSubject, exerciseId: validated.data.exerciseId ?? null },
          run: async () =>
            defaultGeminiConcurrencyLimiter.run(req.account!.uid, async () => {
              const ai = resolveAiClient();
              const response = await ai.models.generateContent({
                model: MODEL_NAME,
                contents: promptContent,
                config: {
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

              const parsedHint = parseAndValidateAiJson(response.text, practiceHintOutputSchema, {
                endpoint,
              });
              return {
                data: parsedHint,
                tokenEstimate: Math.ceil(
                  (promptContent.length + (response.text?.length ?? 0)) / 4
                ),
              };
            }),
        });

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

        // Resolve authoritative exercise title, prompt, maxScore & rubric strictly server-side
        const authoritativeExercise = await resolveAuthoritativeExamExercise(
          validated.data.exerciseId
        );
        if (!authoritativeExercise) {
          return res.status(404).json({
            error: 'Official exam exercise not found.',
            code: 'EXERCISE_NOT_FOUND',
          });
        }

        // If grading inside a mock exam session, verify session ownership, active status,
        // and sujet membership BEFORE consuming Gemini quota.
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

        // Strictly validate Base64, real image magic bytes, and 5 MB decoded limit BEFORE reserving quota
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

        const quotaResult = await executeWithAiQuota<z.infer<typeof examOutputSchema>>({
          uid: req.account!.uid,
          endpoint,
          idempotencyKey: extractAiIdempotencyKey(req),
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
          run: async () =>
            defaultGeminiConcurrencyLimiter.run(req.account!.uid, async () => {
              const ai = resolveAiClient();
              const response = await ai.models.generateContent({
                model: MODEL_NAME,
                contents: { parts },
                config: {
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

              const parsedGrade = parseAndValidateAiJson(response.text, examOutputSchema, {
                endpoint,
              });
              return {
                data: parsedGrade,
                tokenEstimate: Math.ceil(
                  (promptText.length + (response.text?.length ?? 0)) / 4
                ),
              };
            }),
        });

        // Persist server-verified per-exercise grade into the active mock exam session
        if (validated.data.mockSessionId !== undefined) {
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

  if (options.mountFrontend === false) {
    app.all('/api/*', (_req, res) => {
      const correlationId = getCorrelationId();
      return res.status(404).json({
        error: 'API endpoint not found.',
        code: 'API_ROUTE_NOT_FOUND',
        ...(correlationId ? { correlationId } : {}),
      });
    });
  } else if (!runtimeConfig.isProduction) {
    // Ensure unmatched /api/* endpoints return structured JSON 404 even in dev mode
    app.all('/api/*', (_req, res) => {
      const correlationId = getCorrelationId();
      return res.status(404).json({
        error: 'API endpoint not found.',
        code: 'API_ROUTE_NOT_FOUND',
        ...(correlationId ? { correlationId } : {}),
      });
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    registerUnmatchedApiAndProductionStaticRoutes(app, distPath);
  }

  app.use(createGlobalErrorHandler());

  return { app, runtimeConfig };
}

async function startServer() {
  let isShuttingDown = false;
  const { app, runtimeConfig } = await createApp({
    isShuttingDown: () => isShuttingDown,
  });

  logger.info('startup_config_validated', {
    nodeEnv: runtimeConfig.nodeEnv,
    port: runtimeConfig.port,
    schedulerEnabled: runtimeConfig.schedulerEnabled,
    sqlPoolMax: runtimeConfig.sqlPoolMax,
    sqlSslMode: runtimeConfig.sqlSslMode,
    sqlConfigured: runtimeConfig.sqlConfigured,
    geminiConfigured: runtimeConfig.geminiConfigured,
    instanceId: SCHEDULER_INSTANCE_ID,
  });

  const scheduledTimers: NodeJS.Timeout[] = [];
  let localDocReconcileInFlight = false;

  const runDistributedMaintenanceJobs = async () => {
    if (isShuttingDown || !runtimeConfig.schedulerEnabled) return;

    await runWithDistributedSchedulerLock(
      {
        jobName: 'ai_quota_reclamation',
        leaseTtlMs: 90_000,
        cooldownMs: 110_000,
      },
      () => reclaimAllExpiredAiReservations()
    ).catch((err) => {
      logger.error('scheduler_ai_quota_reclamation_failed', { error: err });
    });

    await runWithDistributedSchedulerLock(
      {
        jobName: 'rate_limit_cleanup',
        leaseTtlMs: 90_000,
        cooldownMs: 110_000,
      },
      () => cleanupExpiredRateLimitBuckets()
    ).catch((err) => {
      logger.error('scheduler_rate_limit_cleanup_failed', { error: err });
    });
  };

  const runDistributedPeakReminderJob = async () => {
    if (isShuttingDown || !runtimeConfig.schedulerEnabled) return;

    await runWithDistributedSchedulerLock(
      {
        jobName: 'peak_study_reminder_sweep',
        leaseTtlMs: 5 * 60_000,
        cooldownMs: 9 * 60_000,
      },
      () => runAutomatedPeakReminderSweep()
    ).catch((err) => {
      logger.error('scheduler_peak_reminder_sweep_failed', { error: err });
    });
  };

  const runLocalDocumentReconciliation = async () => {
    if (isShuttingDown || !runtimeConfig.schedulerEnabled || localDocReconcileInFlight) return;
    localDocReconcileInFlight = true;
    try {
      await reconcileOrphanedDocumentFiles();
    } catch (err) {
      logger.error('document_storage_reconciliation_failed', { error: err });
    } finally {
      localDocReconcileInFlight = false;
    }
  };

  const httpServer: Server = app.listen(runtimeConfig.port, '0.0.0.0', () => {
    logger.info('fahamni_server_listening', {
      port: runtimeConfig.port,
      nodeEnv: runtimeConfig.nodeEnv,
      instanceId: SCHEDULER_INSTANCE_ID,
    });

    if (runtimeConfig.schedulerEnabled && runtimeConfig.sqlConfigured) {
      void runDistributedMaintenanceJobs();
      void runLocalDocumentReconciliation();

      const quotaReclaimTimer = setInterval(() => {
        void runDistributedMaintenanceJobs();
      }, 2 * 60 * 1000);
      quotaReclaimTimer.unref();
      scheduledTimers.push(quotaReclaimTimer);

      const initialSweepTimer = setTimeout(() => {
        void runDistributedPeakReminderJob();
      }, 15_000);
      initialSweepTimer.unref();
      scheduledTimers.push(initialSweepTimer);

      const recurringSweepTimer = setInterval(() => {
        void runDistributedPeakReminderJob();
        void runLocalDocumentReconciliation();
      }, 10 * 60 * 1000);
      recurringSweepTimer.unref();
      scheduledTimers.push(recurringSweepTimer);
    }
  });

  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;

  let shutdownPromise: Promise<void> | null = null;
  const gracefulShutdown = (signal: string) => {
    if (shutdownPromise) return shutdownPromise;
    isShuttingDown = true;

    shutdownPromise = (async () => {
      logger.info('graceful_shutdown_started', {
        signal,
        activeSseStreams: getActiveDailyGoalStreamCount(),
      });

      for (const timer of scheduledTimers) {
        clearInterval(timer);
        clearTimeout(timer);
      }

      const closedSseStreams = closeAllDailyGoalStreams();

      await new Promise<void>((resolve) => {
        const forceTimer = setTimeout(() => {
          logger.warn('http_server_drain_timeout_forcing_close', { signal });
          httpServer.closeAllConnections?.();
          resolve();
        }, 10_000);
        forceTimer.unref();

        httpServer.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
        httpServer.closeIdleConnections?.();
      });

      await closeDatabasePool(5_000);

      logger.info('graceful_shutdown_completed', {
        signal,
        closedSseStreams,
      });
      process.exit(0);
    })();

    return shutdownPromise;
  };

  process.once('SIGTERM', () => {
    void gracefulShutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    void gracefulShutdown('SIGINT');
  });
}

const isDirectServerExecution =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectServerExecution) {
  process.on('unhandledRejection', (reason) => {
    logger.error('process_unhandled_rejection', { error: reason });
  });

  process.on('uncaughtException', (err) => {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'EPIPE' || code === 'ERR_STREAM_DESTROYED') {
      return;
    }
    logger.error('process_uncaught_exception', { error: err });
    process.exit(1);
  });

  startServer().catch((err) => {
    if (err instanceof StartupConfigError) {
      logger.error('startup_configuration_invalid', {
        missingOrInvalid: err.missingOrInvalid,
        error: err.message,
      });
    } else {
      logger.error('server_startup_failed', { error: err });
    }
    process.exit(1);
  });
}
