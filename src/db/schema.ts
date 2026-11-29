import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export interface NotificationPrefs {
  onecDates: boolean;
  weeklyAnalytics: boolean;
  ebbinghausReminders: boolean;
  wilayaRankings: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  onecDates: true,
  weeklyAnalytics: true,
  ebbinghausReminders: true,
  wilayaRankings: false,
};

// ============================================================================
// 1. IDENTITY, STUDENT ONBOARDING & GOVERNANCE (NO TEACHER TABLES)
// ============================================================================

export const profiles = pgTable(
  'profiles',
  {
    uid: text('uid').primaryKey(),
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    arabicName: text('arabic_name').notNull().default(''),
    avatarUrl: text('avatar_url'),
    role: text('role').notNull().default('STUDENT'), // 'STUDENT' | 'ADMIN'
    preferredLang: text('preferred_lang').notNull().default('ar'), // 'ar' | 'fr' | 'en'
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('profiles_role_idx').on(table.role)]
);

export const studentProfiles = pgTable(
  'student_profiles',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .unique()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    educationLevel: text('education_level').notNull().default('BAC'), // 'BEM' | 'BAC' | 'UNIVERSITY'
    academicYear: text('academic_year').notNull().default('3AS'),
    branch: text('branch').notNull().default('Sciences Expérimentales'),
    wilaya: text('wilaya').notNull().default('16 — Alger Centre'),
    lycee: text('lycee').notNull().default('Lycée Frantz Fanon'),
    examCenter: text('exam_center').notNull().default('Centre ONEC Alger-Est'),
    matricule: text('matricule').notNull().default(''),
    phone: text('phone').notNull().default(''),
    dailyGoalMinutes: integer('daily_goal_minutes').notNull().default(90),
    studyStreakDays: integer('study_streak_days').notNull().default(1),
    targetGrade: doublePrecision('target_grade').notNull().default(16.5),
    preferredDialect: text('preferred_dialect').notNull().default('mixte'),
    pedagogicStyle: text('pedagogic_style').notNull().default('rigorous'),
    autoOcrBareme: boolean('auto_ocr_bareme').notNull().default(true),
    darkFormulaMode: boolean('dark_formula_mode').notNull().default(false),
    notificationsJson: jsonb('notifications_json')
      .$type<NotificationPrefs>()
      .notNull()
      .default(DEFAULT_NOTIFICATION_PREFS),
    creditsDzd: integer('credits_dzd').notNull().default(1250),
    planTier: text('plan_tier').notNull().default('FREE'), // 'FREE' | 'STUDENT_PRO' | 'PREMIUM'
    onboardingCompleted: boolean('onboarding_completed').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('student_profiles_level_idx').on(table.educationLevel),
    index('student_profiles_wilaya_idx').on(table.wilaya),
  ]
);

// ============================================================================
// 2. ALGERIAN ACADEMIC TAXONOMY (BEM / BAC / UNIVERSITY)
// ============================================================================

export const educationLevels = pgTable('education_levels', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // 'BEM' | 'BAC' | 'UNIVERSITY'
  name: text('name').notNull(),
  arabicName: text('arabic_name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const academicYears = pgTable(
  'academic_years',
  {
    id: serial('id').primaryKey(),
    levelId: integer('level_id')
      .notNull()
      .references(() => educationLevels.id, { onDelete: 'cascade' }),
    code: text('code').notNull(), // '4AM', '3AS', 'L1', 'M2'
    label: text('label').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [uniqueIndex('academic_years_level_code_uidx').on(table.levelId, table.code)]
);

export const branches = pgTable(
  'branches',
  {
    id: serial('id').primaryKey(),
    levelId: integer('level_id')
      .notNull()
      .references(() => educationLevels.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    arabicName: text('arabic_name').notNull(),
  },
  (table) => [index('branches_level_idx').on(table.levelId)]
);

export const subjects = pgTable(
  'subjects',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    arabicName: text('arabic_name').notNull(),
    branchId: integer('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    coefficient: integer('coefficient').notNull().default(3),
    colorToken: text('color_token').notNull().default('primary'),
  },
  (table) => [index('subjects_branch_idx').on(table.branchId)]
);

export const universities = pgTable('universities', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  arabicName: text('arabic_name').notNull(),
  wilaya: text('wilaya').notNull(),
  city: text('city').notNull(),
});

export const faculties = pgTable(
  'faculties',
  {
    id: serial('id').primaryKey(),
    universityId: integer('university_id')
      .notNull()
      .references(() => universities.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    arabicName: text('arabic_name').notNull(),
  },
  (table) => [uniqueIndex('faculties_univ_code_uidx').on(table.universityId, table.code)]
);

export const departments = pgTable(
  'departments',
  {
    id: serial('id').primaryKey(),
    facultyId: integer('faculty_id')
      .notNull()
      .references(() => faculties.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    arabicName: text('arabic_name').notNull(),
  },
  (table) => [uniqueIndex('departments_fac_code_uidx').on(table.facultyId, table.code)]
);

// ============================================================================
// 3. DOCUMENTS, EXAM ARCHIVE & SOLUTIONS
// ============================================================================

export const documents = pgTable(
  'documents',
  {
    id: serial('id').primaryKey(),
    storageKey: text('storage_key').notNull().unique(),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256Checksum: text('sha256_checksum').notNull(),
    uploadedByUid: text('uploaded_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    visibility: text('visibility').notNull().default('AUTHENTICATED'), // 'PUBLIC' | 'AUTHENTICATED' | 'PRIVATE'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('documents_uploader_idx').on(table.uploadedByUid)]
);

export const exams = pgTable(
  'exams',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    title: text('title').notNull(),
    arabicTitle: text('arabic_title').notNull().default(''),
    program: text('program').notNull(), // 'BAC' | 'BEM' | 'UNIVERSITY'
    year: integer('year').notNull(),
    sessionLabel: text('session_label').notNull().default('Session Normale'),
    levelId: integer('level_id').references(() => educationLevels.id, { onDelete: 'set null' }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    branchId: integer('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    universityId: integer('university_id').references(() => universities.id, { onDelete: 'set null' }),
    facultyId: integer('faculty_id').references(() => faculties.id, { onDelete: 'set null' }),
    departmentId: integer('department_id').references(() => departments.id, { onDelete: 'set null' }),
    specialty: text('specialty').notNull().default(''),
    semester: text('semester').notNull().default(''), // e.g. 'S1', 'S2', 'Annuel'
    coeff: integer('coeff').notNull().default(5),
    durationMinutes: integer('duration_minutes').notNull().default(210),
    difficultyScore: doublePrecision('difficulty_score').notNull().default(7.5),
    difficultyLabel: text('difficulty_label').notNull().default('Élevée'),
    topicsJson: jsonb('topics_json').$type<string[]>().notNull().default([]),
    source: text('source').notNull().default('ONEC Algérie — Ministère de l’Éducation Nationale'),
    verificationStatus: text('verification_status').notNull().default('VERIFIED'), // 'VERIFIED' | 'PENDING' | 'AI_ASSISTED'
    publicationStatus: text('publication_status').notNull().default('PUBLISHED'), // 'PUBLISHED' | 'DRAFT' | 'ARCHIVED'
    originalDocumentId: integer('original_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    viewCount: integer('view_count').notNull().default(0),
    downloadCount: integer('download_count').notNull().default(0),
    contentJson: jsonb('content_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('exams_program_year_idx').on(table.program, table.year),
    index('exams_subject_idx').on(table.subjectId),
    index('exams_branch_idx').on(table.branchId),
    index('exams_university_idx').on(table.universityId),
    index('exams_publication_idx').on(table.publicationStatus),
  ]
);

export const examSolutions = pgTable(
  'exam_solutions',
  {
    id: serial('id').primaryKey(),
    examId: integer('exam_id')
      .notNull()
      .references(() => exams.id, { onDelete: 'cascade' }),
    solutionType: text('solution_type').notNull().default('OFFICIAL_MINISTRY'), // 'OFFICIAL_MINISTRY' | 'AI_GENERATED'
    isOfficial: boolean('is_official').notNull().default(true),
    verificationStatus: text('verification_status').notNull().default('VERIFIED'),
    summaryText: text('summary_text').notNull().default(''),
    structuredStepsJson: jsonb('structured_steps_json').$type<unknown[]>().notNull().default([]),
    solutionDocumentId: integer('solution_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    createdByUid: text('created_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('exam_solutions_exam_idx').on(table.examId)]
);

// ============================================================================
// 4. DIGITAL COURSES, LESSONS, EXERCISES, QUIZZES & PROGRESS
// ============================================================================

export const courses = pgTable(
  'courses',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    branchId: integer('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    levelId: integer('level_id').references(() => educationLevels.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    arabicTitle: text('arabic_title').notNull().default(''),
    description: text('description').notNull().default(''),
    estimatedMinutes: integer('estimated_minutes').notNull().default(45),
    sortOrder: integer('sort_order').notNull().default(0),
    isPublished: boolean('is_published').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('courses_subject_idx').on(table.subjectId)]
);

export const lessons = pgTable(
  'lessons',
  {
    id: serial('id').primaryKey(),
    courseId: integer('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    arabicTitle: text('arabic_title').notNull().default(''),
    contentMarkdown: text('content_markdown').notNull().default(''),
    keyFormulasJson: jsonb('key_formulas_json').$type<string[]>().notNull().default([]),
    estimatedMinutes: integer('estimated_minutes').notNull().default(20),
    sortOrder: integer('sort_order').notNull().default(0),
    isPublished: boolean('is_published').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('lessons_course_idx').on(table.courseId)]
);

export const exercises = pgTable(
  'exercises',
  {
    id: serial('id').primaryKey(),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    branchId: integer('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    lessonId: integer('lesson_id').references(() => lessons.id, { onDelete: 'set null' }),
    exerciseType: text('exercise_type').notNull().default('MCQ'), // 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING'
    difficulty: text('difficulty').notNull().default('Medium'),
    sourceTag: text('source_tag').notNull().default('BAC ONEC'),
    promptText: text('prompt_text').notNull(),
    formulaLatex: text('formula_latex').notNull().default(''),
    optionsJson: jsonb('options_json').$type<{ label: string; text: string; latex?: string }[]>().notNull().default([]),
    correctAnswer: text('correct_answer').notNull(),
    explanationJson: jsonb('explanation_json').$type<Record<string, unknown>>().notNull().default({}),
    trapTip: text('trap_tip').notNull().default(''),
    points: doublePrecision('points').notNull().default(2),
    isPublished: boolean('is_published').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('exercises_subject_idx').on(table.subjectId)]
);

export const quizzes = pgTable(
  'quizzes',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    levelId: integer('level_id').references(() => educationLevels.id, { onDelete: 'set null' }),
    quizType: text('quiz_type').notNull().default('DIAGNOSTIC'), // 'DIAGNOSTIC' | 'TIMED_MOCK' | 'WEAK_POINT_DRILL'
    durationMinutes: integer('duration_minutes').notNull().default(20),
    questionIdsJson: jsonb('question_ids_json').$type<number[]>().notNull().default([]),
    isPublished: boolean('is_published').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('quizzes_subject_idx').on(table.subjectId)]
);

export const quizAttempts = pgTable(
  'quiz_attempts',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    quizId: integer('quiz_id').references(() => quizzes.id, { onDelete: 'set null' }),
    subjectName: text('subject_name').notNull(),
    attemptType: text('attempt_type').notNull().default('PRACTICE'),
    score: doublePrecision('score').notNull().default(0),
    maxScore: doublePrecision('max_score').notNull().default(20),
    accuracyPercent: integer('accuracy_percent').notNull().default(0),
    durationSeconds: integer('duration_seconds').notNull().default(0),
    weakTopicsJson: jsonb('weak_topics_json').$type<string[]>().notNull().default([]),
    completedAt: timestamp('completed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('quiz_attempts_profile_idx').on(table.profileUid),
    index('quiz_attempts_completed_idx').on(table.completedAt),
  ]
);

export const quizAnswers = pgTable(
  'quiz_answers',
  {
    id: serial('id').primaryKey(),
    attemptId: integer('attempt_id')
      .notNull()
      .references(() => quizAttempts.id, { onDelete: 'cascade' }),
    exerciseId: integer('exercise_id').references(() => exercises.id, { onDelete: 'set null' }),
    selectedAnswer: text('selected_answer').notNull(),
    isCorrect: boolean('is_correct').notNull().default(false),
    timeSpentSeconds: integer('time_spent_seconds').notNull().default(0),
    aiFeedback: text('ai_feedback').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('quiz_answers_attempt_idx').on(table.attemptId)]
);

export const studentProgress = pgTable(
  'student_progress',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    lessonId: integer('lesson_id').references(() => lessons.id, { onDelete: 'set null' }),
    examId: integer('exam_id').references(() => exams.id, { onDelete: 'set null' }),
    masteryPercent: integer('mastery_percent').notNull().default(0),
    studyMinutes: integer('study_minutes').notNull().default(0),
    dailyGoalType: text('daily_goal_type').notNull().default('TIME'), // 'TIME' | 'EXERCISES'
    dailyGoalTargetMinutes: integer('daily_goal_target_minutes').notNull().default(90),
    dailyGoalTargetExercises: integer('daily_goal_target_exercises').notNull().default(5),
    status: text('status').notNull().default('IN_PROGRESS'), // 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'MASTERED'
    weakTopicTag: text('weak_topic_tag').notNull().default(''),
    lastAccessedAt: timestamp('last_accessed_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('student_progress_profile_idx').on(table.profileUid),
    index('student_progress_exam_idx').on(table.profileUid, table.examId),
    index('student_progress_lesson_idx').on(table.profileUid, table.lessonId),
  ]
);

export const dailyStudyTasks = pgTable(
  'daily_study_tasks',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    taskDate: text('task_date').notNull(), // UTC YYYY-MM-DD
    title: text('title').notNull(),
    category: text('category').notNull().default('STUDY_SESSION'), // 'EXERCISE' | 'LESSON' | 'STUDY_SESSION' | 'EXAM_REVIEW'
    estimatedMinutes: integer('estimated_minutes').notNull().default(20),
    isCompleted: boolean('is_completed').notNull().default(false),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('daily_study_tasks_user_date_idx').on(table.profileUid, table.taskDate)]
);

export const favorites = pgTable(
  'favorites',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    itemType: text('item_type').notNull(), // 'EXAM' | 'COURSE' | 'LESSON'
    itemId: integer('item_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('favorites_user_item_uidx').on(table.profileUid, table.itemType, table.itemId),
    index('favorites_profile_idx').on(table.profileUid),
  ]
);

// ============================================================================
// 5. GEMINI AI TUTOR PERSISTENCE
// ============================================================================

export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    subjectName: text('subject_name').notNull().default('Mathématiques'),
    dialect: text('dialect').notNull().default('ar'),
    tone: text('tone').notNull().default('socratic'),
    isSaved: boolean('is_saved').notNull().default(false),
    messageCount: integer('message_count').notNull().default(0),
    lastMessagePreview: text('last_message_preview').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('ai_conversations_profile_idx').on(table.profileUid),
    index('ai_conversations_updated_idx').on(table.updatedAt),
  ]
);

export const aiMessages = pgTable(
  'ai_messages',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .notNull()
      .references(() => aiConversations.id, { onDelete: 'cascade' }),
    role: text('role').notNull(), // 'user' | 'assistant'
    content: text('content').notNull(),
    structuredJson: jsonb('structured_json').$type<Record<string, unknown> | null>(),
    attachmentName: text('attachment_name'),
    attachmentMimeType: text('attachment_mime_type'),
    isAiGenerated: boolean('is_ai_generated').notNull().default(false),
    feedbackRating: integer('feedback_rating'), // 1 = helpful, -1 = not helpful
    tokenEstimate: integer('token_estimate').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('ai_messages_conv_idx').on(table.conversationId)]
);

// ============================================================================
// 6. SUBSCRIPTIONS, PAYMENTS, NOTIFICATIONS & AUDIT LOGS
// ============================================================================

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    planTier: text('plan_tier').notNull().default('FREE'), // 'FREE' | 'STUDENT_PRO' | 'PREMIUM'
    billingCycle: text('billing_cycle').notNull().default('MONTHLY'), // 'MONTHLY' | 'YEARLY'
    priceDzd: integer('price_dzd').notNull().default(0),
    status: text('status').notNull().default('ACTIVE'), // 'ACTIVE' | 'CANCELLED' | 'EXPIRED'
    aiDailyLimit: integer('ai_daily_limit').notNull().default(15),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }).defaultNow().notNull(),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('subscriptions_profile_idx').on(table.profileUid)]
);

export const payments = pgTable(
  'payments',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    subscriptionId: integer('subscription_id').references(() => subscriptions.id, {
      onDelete: 'set null',
    }),
    amountDzd: integer('amount_dzd').notNull(),
    currency: text('currency').notNull().default('DZD'),
    provider: text('provider').notNull().default('MODULAR_MANUAL'),
    referenceCode: text('reference_code').notNull().unique(),
    status: text('status').notNull().default('COMPLETED'), // 'COMPLETED' | 'PENDING' | 'FAILED'
    metadataJson: jsonb('metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('payments_profile_idx').on(table.profileUid)]
);

export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    category: text('category').notNull().default('SYSTEM'), // 'EXAM' | 'STUDY' | 'SUBSCRIPTION' | 'SYSTEM'
    title: text('title').notNull(),
    body: text('body').notNull(),
    isRead: boolean('is_read').notNull().default(false),
    linkPage: text('link_page').notNull().default('dashboard'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('notifications_profile_idx').on(table.profileUid),
    index('notifications_unread_idx').on(table.profileUid, table.isRead),
  ]
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUid: text('actor_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('audit_logs_actor_idx').on(table.actorUid),
    index('audit_logs_created_idx').on(table.createdAt),
  ]
);

// ============================================================================
// RELATIONS
// ============================================================================

export const profilesRelations = relations(profiles, ({ one, many }) => ({
  studentProfile: one(studentProfiles, {
    fields: [profiles.uid],
    references: [studentProfiles.profileUid],
  }),
  auditLogs: many(auditLogs),
  favorites: many(favorites),
  conversations: many(aiConversations),
  quizAttempts: many(quizAttempts),
  progress: many(studentProgress),
  dailyStudyTasks: many(dailyStudyTasks),
  subscriptions: many(subscriptions),
  notifications: many(notifications),
}));

export const studentProfilesRelations = relations(studentProfiles, ({ one }) => ({
  profile: one(profiles, {
    fields: [studentProfiles.profileUid],
    references: [profiles.uid],
  }),
}));

export const examsRelations = relations(exams, ({ one, many }) => ({
  subject: one(subjects, { fields: [exams.subjectId], references: [subjects.id] }),
  branch: one(branches, { fields: [exams.branchId], references: [branches.id] }),
  university: one(universities, { fields: [exams.universityId], references: [universities.id] }),
  faculty: one(faculties, { fields: [exams.facultyId], references: [faculties.id] }),
  department: one(departments, { fields: [exams.departmentId], references: [departments.id] }),
  originalDocument: one(documents, {
    fields: [exams.originalDocumentId],
    references: [documents.id],
  }),
  solutions: many(examSolutions),
}));

export const examSolutionsRelations = relations(examSolutions, ({ one }) => ({
  exam: one(exams, { fields: [examSolutions.examId], references: [exams.id] }),
  solutionDocument: one(documents, {
    fields: [examSolutions.solutionDocumentId],
    references: [documents.id],
  }),
}));

export const coursesRelations = relations(courses, ({ one, many }) => ({
  subject: one(subjects, { fields: [courses.subjectId], references: [subjects.id] }),
  lessons: many(lessons),
}));

export const lessonsRelations = relations(lessons, ({ one }) => ({
  course: one(courses, { fields: [lessons.courseId], references: [courses.id] }),
}));

export const aiConversationsRelations = relations(aiConversations, ({ one, many }) => ({
  profile: one(profiles, {
    fields: [aiConversations.profileUid],
    references: [profiles.uid],
  }),
  messages: many(aiMessages),
}));

export const aiMessagesRelations = relations(aiMessages, ({ one }) => ({
  conversation: one(aiConversations, {
    fields: [aiMessages.conversationId],
    references: [aiConversations.id],
  }),
}));
