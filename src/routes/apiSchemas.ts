import { z } from 'zod';
import { MAX_PDF_BASE64_CHARS } from '../db/documents.ts';

export const logStudySessionSchema = z
  .object({
    durationMinutes: z.number().int().min(1).max(120),
    label: z.string().trim().min(2, 'Session label must be at least 2 characters.').max(120),
  })
  .strict();

export const studyGoalProgressSchema = z
  .object({
    activityType: z.enum(['EXERCISE', 'STUDY_SESSION']),
    durationMinutes: z.number().int().min(1).max(120),
    label: z.string().trim().min(2, 'Activity label must be at least 2 characters.').max(120),
    subjectName: z.string().trim().max(80).optional(),
  })
  .strict();

export const createDailyTaskSchema = z.object({
  title: z.string().trim().min(2, 'Task title must be at least 2 characters.').max(140),
  category: z.enum(['EXERCISE', 'LESSON', 'STUDY_SESSION', 'EXAM_REVIEW']).default('STUDY_SESSION'),
  estimatedMinutes: z.number().int().min(5).max(180).default(20),
});

export const toggleDailyTaskSchema = z.object({
  isCompleted: z.boolean(),
});

export const dailyGoalConfigSchema = z.object({
  goalType: z.enum(['TIME', 'EXERCISES']),
  targetMinutes: z.number().int().min(15).max(480),
  targetExercises: z.number().int().min(1).max(50),
});

export const performanceTelemetryMetricItemSchema = z.object({
  name: z.enum(['LCP', 'FCP', 'CLS', 'FID', 'INP', 'TTFB', 'RouteLoad', 'PdfRender']),
  value: z.number().min(0).max(120_000),
  rating: z.enum(['good', 'needs-improvement', 'poor']),
  routeId: z.string().trim().max(50).optional(),
  timestamp: z.number().min(0).optional(),
});

export const performanceTelemetryPayloadSchema = z.object({
  metrics: z.array(performanceTelemetryMetricItemSchema).min(1).max(50),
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

export function detectPrivilegedProfileFields(body: unknown): string[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  return Object.keys(body as Record<string, unknown>).filter((key) =>
    PRIVILEGED_ACCOUNT_FIELDS.has(key.toLowerCase())
  );
}

export const onboardingSchema = z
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

export const profileUpdateSchema = z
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

export const adminPdfUploadSchema = z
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

export const userCustomExamUploadSchema = z
  .object({
    title: z.string().trim().min(3, 'Title must be at least 3 characters.').max(120),
    program: z.enum(['BAC', 'BEM', 'UNIVERSITY']).optional().default('BAC'),
    year: z.number().int().min(1995).max(2030).optional().default(new Date().getFullYear()),
    subjectName: z.string().trim().min(1, 'Subject is required.').max(120),
    branchName: z.string().trim().max(120).optional().nullable(),
    examPdfBase64: z.string().min(40, 'Exam PDF file is required.').max(MAX_PDF_BASE64_CHARS + 128, 'Exam PDF exceeds 12 MB limit.'),
    solutionPdfBase64: z.string().max(MAX_PDF_BASE64_CHARS + 128, 'Solution PDF exceeds 12 MB limit.').optional().nullable(),
    visibility: z.enum(['PRIVATE', 'AUTHENTICATED', 'PUBLIC']).optional().default('PRIVATE'),
  })
  .strict();

export const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  subjectName: z.string().trim().min(1).max(80).optional(),
  dialect: z.enum(['ar', 'fr', 'en']).optional(),
  tone: z.enum(['socratic', 'direct', 'darija']).optional(),
});

export const updateConversationSchema = z.object({
  title: z.string().trim().min(1, 'Title cannot be empty.').max(120).optional(),
  isSaved: z.boolean().optional(),
  subjectName: z.string().trim().min(1).max(80).optional(),
  dialect: z.enum(['ar', 'fr', 'en']).optional(),
  tone: z.enum(['socratic', 'direct', 'darija']).optional(),
});

export const feedbackSchema = z.object({
  rating: z.union([z.literal(1), z.literal(-1), z.null()]),
});

export const createMockSessionSchema = z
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

export const updateMockSessionSujetSchema = z
  .object({
    sujetChoice: z.union([z.literal(1), z.literal(2)]),
  })
  .strict();

export const recordMockAttemptSchema = z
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

export const lessonProgressSchema = z.object({
  status: z.enum(['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'MASTERED']),
  studyMinutesDelta: z.number().int().min(0).max(60).optional(),
});

export const learningGoalsSchema = z.object({
  dailyGoalMinutes: z.number().int().min(15).max(480),
  targetGrade: z.number().min(10).max(20),
});

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, 'Idempotency key must be at least 8 characters.')
  .max(128, 'Idempotency key must be at most 128 characters.')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency key contains unsupported characters.');

export const changeSubscriptionSchema = z
  .object({
    planTier: z.enum(['FREE', 'STUDENT_PRO', 'PREMIUM']),
    billingCycle: z.enum(['MONTHLY', 'YEARLY']),
    paymentMethod: z.enum(['EDAHABIA', 'CIB', 'WALLET_DZD', 'FREE_TIER']),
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

export const topUpWalletSchema = z.object({
  amountDzd: z.union([z.literal(500), z.literal(1000), z.literal(2000), z.literal(5000)]),
  paymentMethod: z.enum(['EDAHABIA', 'CIB']),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export const adminUserPatchSchema = z
  .object({
    role: z.enum(['STUDENT', 'ADMIN']).optional(),
    isActive: z.boolean().optional(),
    planTier: z.enum(['FREE', 'STUDENT_PRO', 'PREMIUM']).optional(),
    reason: z.string().trim().max(240).optional(),
    confirmAction: z.boolean().optional(),
  })
  .strict();

export const adminBootstrapSchema = z
  .object({
    bootstrapToken: z.string().trim().min(1, 'Bootstrap token is required.').max(256),
  })
  .strict();

export const adminCreateExamSchema = z.object({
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

export const adminPatchExamSchema = z.object({
  publicationStatus: z.enum(['PUBLISHED', 'DRAFT', 'ARCHIVED']).optional(),
  verificationStatus: z.enum(['VERIFIED', 'PENDING', 'AI_ASSISTED']).optional(),
});

export const adminSyncExamArchiveSchema = z
  .object({
    manifestUrl: z.string().trim().max(2048).optional(),
    manifestText: z.string().max(1_050_000).optional(),
    format: z.enum(['auto', 'json', 'csv']).optional().default('auto'),
    dryRun: z.boolean().optional().default(false),
    confirmAction: z.boolean().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const hasUrl = Boolean(data.manifestUrl && data.manifestUrl.trim().length > 0);
    const hasText = Boolean(data.manifestText && data.manifestText.trim().length > 0);
    if (!hasUrl && !hasText) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['manifestUrl'],
        message: 'Provide either a cloud manifestUrl or inline manifestText.',
      });
    }
  });

export const adminCreateCourseSchema = z.object({
  title: z.string().trim().min(3).max(180),
  arabicTitle: z.string().trim().max(180).optional().default(''),
  description: z.string().trim().min(5).max(500),
  subjectId: z.number().int().positive(),
  levelId: z.number().int().positive().nullable().optional(),
  estimatedMinutes: z.number().int().min(10).max(300).optional().default(45),
});

export const adminCreateLessonSchema = z.object({
  courseId: z.number().int().positive(),
  title: z.string().trim().min(3).max(180),
  arabicTitle: z.string().trim().max(180).optional().default(''),
  contentMarkdown: z.string().trim().min(10).max(6000),
  keyFormulas: z.array(z.string().trim().max(240)).max(8).optional().default([]),
  estimatedMinutes: z.number().int().min(5).max(180).optional().default(20),
});

export const adminCreateExerciseSchema = z.object({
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

export const adminCreateSubjectSchema = z.object({
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(2).max(120),
  arabicName: z.string().trim().min(2).max(120),
  coefficient: z.number().int().min(1).max(10),
});

export const adminCreateBranchSchema = z.object({
  levelId: z.number().int().positive(),
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(2).max(120),
  arabicName: z.string().trim().min(2).max(120),
});

export const adminCreateUniversitySchema = z.object({
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(3).max(160),
  arabicName: z.string().trim().min(2).max(160),
  wilaya: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(80),
});

export const adminAiQuotaOverrideSchema = z.object({
  overrideDailyLimit: z.number().int().min(1).max(100000).nullable().optional(),
  isUnlimited: z.boolean().optional().default(false),
  reason: z.string().trim().max(300).optional().default(''),
  expiresAtIso: z.string().datetime().nullable().optional(),
});

export const evaluateSmartReminderSchema = z.object({
  tzOffsetMinutes: z.number().int().min(-720).max(840).optional(),
});
