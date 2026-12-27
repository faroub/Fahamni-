import { relations, sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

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

export const profiles = sqliteTable(
  'profiles',
  {
    uid: text('uid').primaryKey(),
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    arabicName: text('arabic_name').notNull().default(''),
    avatarUrl: text('avatar_url'),
    role: text('role').notNull().default('STUDENT'), // 'STUDENT' | 'ADMIN'
    preferredLang: text('preferred_lang').notNull().default('ar'), // 'ar' | 'fr' | 'en'
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    tokensRevokedAt: text('tokens_revoked_at'), // ISO 8601 UTC
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('profiles_role_idx').on(table.role),
    uniqueIndex('profiles_email_lower_uidx').on(sql`lower(${table.email})`),
    check('profiles_valid_role', sql`${table.role} IN ('STUDENT', 'ADMIN')`),
  ]
);

export const studentProfiles = sqliteTable(
  'student_profiles',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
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
    studyStreakDays: integer('study_streak_days').notNull().default(0),
    targetGrade: real('target_grade').notNull().default(16.5),
    preferredDialect: text('preferred_dialect').notNull().default('mixte'),
    pedagogicStyle: text('pedagogic_style').notNull().default('rigorous'),
    autoOcrBareme: integer('auto_ocr_bareme', { mode: 'boolean' }).notNull().default(true),
    darkFormulaMode: integer('dark_formula_mode', { mode: 'boolean' }).notNull().default(false),
    notificationsJson: text('notifications_json', { mode: 'json' })
      .$type<NotificationPrefs>()
      .notNull()
      .default(DEFAULT_NOTIFICATION_PREFS),
    creditsDzd: integer('credits_dzd').notNull().default(1250),
    planTier: text('plan_tier').notNull().default('FREE'), // 'FREE' | 'STUDENT_PRO' | 'PREMIUM'
    onboardingCompleted: integer('onboarding_completed', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('student_profiles_level_idx').on(table.educationLevel),
    index('student_profiles_wilaya_idx').on(table.wilaya),
    check('student_profiles_credits_non_negative', sql`${table.creditsDzd} >= 0`),
    check('student_profiles_streak_non_negative', sql`${table.studyStreakDays} >= 0`),
    check('student_profiles_daily_goal_positive', sql`${table.dailyGoalMinutes} > 0`),
    check(
      'student_profiles_valid_plan_tier',
      sql`${table.planTier} IN ('FREE', 'STUDENT_PRO', 'PREMIUM')`
    ),
  ]
);

// ============================================================================
// 2. ALGERIAN ACADEMIC TAXONOMY (BEM / BAC / UNIVERSITY)
// ============================================================================

export const educationLevels = sqliteTable('education_levels', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(), // 'BEM' | 'BAC' | 'UNIVERSITY'
  name: text('name').notNull(),
  arabicName: text('arabic_name').notNull(),
  sortOrder: integer('sort_order').notNull().default(0),
});

export const academicYears = sqliteTable(
  'academic_years',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    levelId: integer('level_id')
      .notNull()
      .references(() => educationLevels.id, { onDelete: 'cascade' }),
    code: text('code').notNull(), // '4AM', '3AS', 'L1', 'M2'
    label: text('label').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [uniqueIndex('academic_years_level_code_uidx').on(table.levelId, table.code)]
);

export const branches = sqliteTable(
  'branches',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    levelId: integer('level_id')
      .notNull()
      .references(() => educationLevels.id, { onDelete: 'cascade' }),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    arabicName: text('arabic_name').notNull(),
  },
  (table) => [index('branches_level_idx').on(table.levelId)]
);

export const subjects = sqliteTable(
  'subjects',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    arabicName: text('arabic_name').notNull(),
    branchId: integer('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    coefficient: integer('coefficient').notNull().default(3),
    colorToken: text('color_token').notNull().default('primary'),
  },
  (table) => [index('subjects_branch_idx').on(table.branchId)]
);

export const universities = sqliteTable('universities', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  arabicName: text('arabic_name').notNull(),
  wilaya: text('wilaya').notNull(),
  city: text('city').notNull(),
});

export const faculties = sqliteTable(
  'faculties',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    universityId: integer('university_id')
      .notNull()
      .references(() => universities.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    arabicName: text('arabic_name').notNull(),
  },
  (table) => [uniqueIndex('faculties_univ_code_uidx').on(table.universityId, table.code)]
);

export const departments = sqliteTable(
  'departments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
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

export const documents = sqliteTable(
  'documents',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    storageKey: text('storage_key').notNull().unique(),
    originalFilename: text('original_filename').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256Checksum: text('sha256_checksum').notNull(),
    // R2 object storage (replaces local filesystem + bytea pdfData)
    r2Key: text('r2_key').notNull().unique(),
    r2Url: text('r2_url').notNull(),
    uploadedByUid: text('uploaded_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    visibility: text('visibility').notNull().default('AUTHENTICATED'), // 'PUBLIC' | 'AUTHENTICATED' | 'PRIVATE'
    idempotencyKey: text('idempotency_key'),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('documents_uploader_idx').on(table.uploadedByUid),
    uniqueIndex('documents_uploader_idempotency_uidx')
      .on(table.uploadedByUid, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check('documents_size_positive', sql`${table.sizeBytes} > 0`),
    check(
      'documents_valid_visibility',
      sql`${table.visibility} IN ('PUBLIC', 'AUTHENTICATED', 'PRIVATE')`
    ),
  ]
);

export const exams = sqliteTable(
  'exams',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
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
    difficultyScore: real('difficulty_score').notNull().default(7.5),
    difficultyLabel: text('difficulty_label').notNull().default('Élevée'),
    topicsJson: text('topics_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
    source: text('source').notNull().default('ONEC Algérie — Ministère de l’Éducation Nationale'),
    verificationStatus: text('verification_status').notNull().default('VERIFIED'), // 'VERIFIED' | 'PENDING' | 'AI_ASSISTED'
    publicationStatus: text('publication_status').notNull().default('PUBLISHED'), // 'PUBLISHED' | 'DRAFT' | 'ARCHIVED'
    originalDocumentId: integer('original_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    viewCount: integer('view_count').notNull().default(0),
    downloadCount: integer('download_count').notNull().default(0),
    contentJson: text('content_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('exams_program_year_idx').on(table.program, table.year),
    index('exams_subject_idx').on(table.subjectId),
    index('exams_branch_idx').on(table.branchId),
    index('exams_university_idx').on(table.universityId),
    index('exams_publication_idx').on(table.publicationStatus),
    check(
      'exams_valid_publication_status',
      sql`${table.publicationStatus} IN ('PUBLISHED', 'DRAFT', 'ARCHIVED')`
    ),
    check(
      'exams_valid_verification_status',
      sql`${table.verificationStatus} IN ('VERIFIED', 'PENDING', 'AI_ASSISTED', 'UNVERIFIED')`
    ),
  ]
);

export const examSolutions = sqliteTable(
  'exam_solutions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    examId: integer('exam_id')
      .notNull()
      .references(() => exams.id, { onDelete: 'cascade' }),
    solutionType: text('solution_type').notNull().default('OFFICIAL_MINISTRY'), // 'OFFICIAL_MINISTRY' | 'AI_GENERATED'
    isOfficial: integer('is_official', { mode: 'boolean' }).notNull().default(true),
    verificationStatus: text('verification_status').notNull().default('VERIFIED'),
    summaryText: text('summary_text').notNull().default(''),
    structuredStepsJson: text('structured_steps_json', { mode: 'json' }).$type<unknown[]>().notNull().default([]),
    solutionDocumentId: integer('solution_document_id').references(() => documents.id, {
      onDelete: 'set null',
    }),
    createdByUid: text('created_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('exam_solutions_exam_idx').on(table.examId),
    uniqueIndex('exam_solutions_exam_official_uidx').on(table.examId, table.isOfficial),
  ]
);

// ============================================================================
// 4. DIGITAL COURSES, LESSONS, EXERCISES, QUIZZES & PROGRESS
// ============================================================================

export const courses = sqliteTable(
  'courses',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    slug: text('slug').notNull().unique(),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    branchId: integer('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    levelId: integer('level_id').references(() => educationLevels.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    arabicTitle: text('arabic_title').notNull().default(''),
    description: text('description').notNull().default(''),
    estimatedMinutes: integer('estimated_minutes').notNull().default(45),
    sortOrder: integer('sort_order').notNull().default(0),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [index('courses_subject_idx').on(table.subjectId)]
);

export const lessons = sqliteTable(
  'lessons',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    courseId: integer('course_id')
      .notNull()
      .references(() => courses.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    arabicTitle: text('arabic_title').notNull().default(''),
    contentMarkdown: text('content_markdown').notNull().default(''),
    keyFormulasJson: text('key_formulas_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
    estimatedMinutes: integer('estimated_minutes').notNull().default(20),
    sortOrder: integer('sort_order').notNull().default(0),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [index('lessons_course_idx').on(table.courseId)]
);

export const exercises = sqliteTable(
  'exercises',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    branchId: integer('branch_id').references(() => branches.id, { onDelete: 'set null' }),
    lessonId: integer('lesson_id').references(() => lessons.id, { onDelete: 'set null' }),
    exerciseType: text('exercise_type').notNull().default('MCQ'), // 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING'
    difficulty: text('difficulty').notNull().default('Medium'),
    sourceTag: text('source_tag').notNull().default('BAC ONEC'),
    promptText: text('prompt_text').notNull(),
    formulaLatex: text('formula_latex').notNull().default(''),
    optionsJson: text('options_json', { mode: 'json' })
      .$type<{ label: string; text: string; latex?: string }[]>()
      .notNull()
      .default([]),
    correctAnswer: text('correct_answer').notNull(),
    explanationJson: text('explanation_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    trapTip: text('trap_tip').notNull().default(''),
    points: real('points').notNull().default(2),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [index('exercises_subject_idx').on(table.subjectId)]
);

export const quizzes = sqliteTable(
  'quizzes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    levelId: integer('level_id').references(() => educationLevels.id, { onDelete: 'set null' }),
    quizType: text('quiz_type').notNull().default('DIAGNOSTIC'), // 'DIAGNOSTIC' | 'TIMED_MOCK' | 'WEAK_POINT_DRILL'
    durationMinutes: integer('duration_minutes').notNull().default(20),
    questionIdsJson: text('question_ids_json', { mode: 'json' }).$type<number[]>().notNull().default([]),
    isPublished: integer('is_published', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [index('quizzes_subject_idx').on(table.subjectId)]
);

export const quizAttempts = sqliteTable(
  'quiz_attempts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    quizId: integer('quiz_id').references(() => quizzes.id, { onDelete: 'set null' }),
    subjectName: text('subject_name').notNull(),
    attemptType: text('attempt_type').notNull().default('PRACTICE'),
    score: real('score').notNull().default(0),
    maxScore: real('max_score').notNull().default(20),
    accuracyPercent: integer('accuracy_percent').notNull().default(0),
    durationSeconds: integer('duration_seconds').notNull().default(0),
    weakTopicsJson: text('weak_topics_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
    idempotencyKey: text('idempotency_key'),
    completedAt: text('completed_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('quiz_attempts_profile_idx').on(table.profileUid),
    index('quiz_attempts_completed_idx').on(table.completedAt),
    uniqueIndex('quiz_attempts_profile_idempotency_uidx')
      .on(table.profileUid, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check(
      'quiz_attempts_score_bounds',
      sql`${table.score} >= 0 AND ${table.maxScore} > 0 AND ${table.score} <= ${table.maxScore}`
    ),
    check(
      'quiz_attempts_accuracy_bounds',
      sql`${table.accuracyPercent} >= 0 AND ${table.accuracyPercent} <= 100`
    ),
    check('quiz_attempts_duration_non_negative', sql`${table.durationSeconds} >= 0`),
  ]
);

export const quizAnswers = sqliteTable(
  'quiz_answers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    attemptId: integer('attempt_id')
      .notNull()
      .references(() => quizAttempts.id, { onDelete: 'cascade' }),
    exerciseId: integer('exercise_id').references(() => exercises.id, { onDelete: 'set null' }),
    selectedAnswer: text('selected_answer').notNull(),
    isCorrect: integer('is_correct', { mode: 'boolean' }).notNull().default(false),
    timeSpentSeconds: integer('time_spent_seconds').notNull().default(0),
    aiFeedback: text('ai_feedback').notNull().default(''),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [index('quiz_answers_attempt_idx').on(table.attemptId)]
);

export const mockExamSessions = sqliteTable(
  'mock_exam_sessions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    sujetNumber: integer('sujet_number').notNull().default(1), // 1 | 2
    subjectName: text('subject_name').notNull(),
    wilayaLabel: text('wilaya_label').notNull().default('Alger'),
    plannedDurationSeconds: integer('planned_duration_seconds').notNull().default(12600),
    maxScore: real('max_score').notNull().default(20),
    status: text('status').notNull().default('IN_PROGRESS'), // 'IN_PROGRESS' | 'SUBMITTED' | 'EXPIRED'
    attemptId: integer('attempt_id')
      .unique()
      .references(() => quizAttempts.id, { onDelete: 'set null' }),
    startedAt: text('started_at').notNull().default("(datetime('now'))"),
    submittedAt: text('submitted_at'),
  },
  (table) => [
    index('mock_exam_sessions_profile_idx').on(table.profileUid),
    index('mock_exam_sessions_status_idx').on(table.profileUid, table.status),
    check('mock_exam_sessions_valid_sujet', sql`${table.sujetNumber} IN (1, 2)`),
    check(
      'mock_exam_sessions_valid_status',
      sql`${table.status} IN ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED')`
    ),
    check(
      'mock_exam_sessions_valid_duration',
      sql`${table.plannedDurationSeconds} >= 300 AND ${table.plannedDurationSeconds} <= 18000`
    ),
    check(
      'mock_exam_sessions_valid_max_score',
      sql`${table.maxScore} > 0 AND ${table.maxScore} <= 20`
    ),
  ]
);

export const mockExamGrades = sqliteTable(
  'mock_exam_grades',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    sessionId: integer('session_id')
      .notNull()
      .references(() => mockExamSessions.id, { onDelete: 'cascade' }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    exerciseId: text('exercise_id').notNull(),
    score: real('score').notNull(),
    maxScore: real('max_score').notNull(),
    criteriaJson: text('criteria_json', { mode: 'json' })
      .$type<Array<{ label: string; awarded: number; max: number; comment: string }>>()
      .notNull()
      .default([]),
    feedback: text('feedback').notNull().default(''),
    gradedAt: text('graded_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('mock_exam_grades_session_idx').on(table.sessionId),
    index('mock_exam_grades_profile_idx').on(table.profileUid),
    uniqueIndex('mock_exam_grades_session_exercise_uidx').on(table.sessionId, table.exerciseId),
    check(
      'mock_exam_grades_score_bounds',
      sql`${table.score} >= 0 AND ${table.maxScore} > 0 AND ${table.score} <= ${table.maxScore} AND ${table.maxScore} <= 20`
    ),
  ]
);

export const studentProgress = sqliteTable(
  'student_progress',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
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
    idempotencyKey: text('idempotency_key'),
    lastAccessedAt: text('last_accessed_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('student_progress_profile_idx').on(table.profileUid),
    index('student_progress_exam_idx').on(table.profileUid, table.examId),
    index('student_progress_lesson_idx').on(table.profileUid, table.lessonId),
    uniqueIndex('student_progress_subject_uidx')
      .on(table.profileUid, table.subjectId)
      .where(
        sql`${table.subjectId} IS NOT NULL AND ${table.examId} IS NULL AND ${table.lessonId} IS NULL`
      ),
    uniqueIndex('student_progress_exam_uidx')
      .on(table.profileUid, table.examId)
      .where(sql`${table.examId} IS NOT NULL`),
    uniqueIndex('student_progress_lesson_uidx')
      .on(table.profileUid, table.lessonId)
      .where(sql`${table.lessonId} IS NOT NULL`),
    uniqueIndex('student_progress_goal_config_uidx')
      .on(table.profileUid)
      .where(sql`${table.weakTopicTag} = 'DAILY_GOAL_CONFIG'`),
    uniqueIndex('student_progress_idempotency_uidx')
      .on(table.profileUid, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check(
      'student_progress_mastery_bounds',
      sql`${table.masteryPercent} >= 0 AND ${table.masteryPercent} <= 100`
    ),
    check('student_progress_study_minutes_non_negative', sql`${table.studyMinutes} >= 0`),
  ]
);

export const dailyStudyTasks = sqliteTable(
  'daily_study_tasks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    taskDate: text('task_date').notNull(), // UTC YYYY-MM-DD
    title: text('title').notNull(),
    category: text('category').notNull().default('STUDY_SESSION'), // 'EXERCISE' | 'LESSON' | 'STUDY_SESSION' | 'EXAM_REVIEW'
    estimatedMinutes: integer('estimated_minutes').notNull().default(20),
    creditedMinutes: integer('credited_minutes').notNull().default(0),
    creditedExerciseDelta: integer('credited_exercise_delta').notNull().default(0),
    isCompleted: integer('is_completed', { mode: 'boolean' }).notNull().default(false),
    completedAt: text('completed_at'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('daily_study_tasks_user_date_idx').on(table.profileUid, table.taskDate),
    uniqueIndex('daily_study_tasks_starter_uidx')
      .on(table.profileUid, table.taskDate, table.sortOrder)
      .where(sql`${table.sortOrder} < 10`),
    check('daily_study_tasks_minutes_positive', sql`${table.estimatedMinutes} > 0`),
    check(
      'daily_study_tasks_credited_minutes_bounds',
      sql`${table.creditedMinutes} >= 0 AND ${table.creditedMinutes} <= 60`
    ),
    check(
      'daily_study_tasks_credited_ex_delta_bounds',
      sql`${table.creditedExerciseDelta} IN (0, 1)`
    ),
  ]
);

export const dailyGoalSchedules = sqliteTable(
  'daily_goal_schedules',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    effectiveFromDateUtc: text('effective_from_date_utc').notNull(), // UTC YYYY-MM-DD
    goalType: text('goal_type').notNull().default('TIME'), // 'TIME' | 'EXERCISES'
    targetMinutes: integer('target_minutes').notNull().default(90),
    targetExercises: integer('target_exercises').notNull().default(5),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    uniqueIndex('daily_goal_schedules_user_date_uidx').on(
      table.profileUid,
      table.effectiveFromDateUtc
    ),
    index('daily_goal_schedules_user_idx').on(table.profileUid),
    check('daily_goal_schedules_valid_type', sql`${table.goalType} IN ('TIME', 'EXERCISES')`),
    check(
      'daily_goal_schedules_target_minutes_bounds',
      sql`${table.targetMinutes} >= 15 AND ${table.targetMinutes} <= 480`
    ),
    check(
      'daily_goal_schedules_target_exercises_bounds',
      sql`${table.targetExercises} >= 1 AND ${table.targetExercises} <= 50`
    ),
  ]
);

export const dailyGoalMilestones = sqliteTable(
  'daily_goal_milestones',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    milestoneDateUtc: text('milestone_date_utc').notNull(), // UTC YYYY-MM-DD
    goalType: text('goal_type').notNull().default('TIME'), // 'TIME' | 'EXERCISES'
    targetValue: integer('target_value').notNull(),
    achievedValue: integer('achieved_value').notNull(),
    streakAfter: integer('streak_after').notNull(),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    uniqueIndex('daily_goal_milestones_user_date_uidx').on(
      table.profileUid,
      table.milestoneDateUtc
    ),
    check(
      'daily_goal_milestones_positive_vals',
      sql`${table.targetValue} > 0 AND ${table.achievedValue} >= 0 AND ${table.streakAfter} >= 1`
    ),
  ]
);

export const learningActivityEvents = sqliteTable(
  'learning_activity_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    activityType: text('activity_type').notNull(), // 'EXERCISE_ATTEMPT' | 'MOCK_EXAM' | 'LESSON_STUDY' | 'EXAM_REVIEW' | 'STUDY_SESSION' | 'MANUAL_EXERCISE' | 'DAILY_TASK'
    sourceTable: text('source_table').notNull(), // 'quiz_attempts' | 'student_progress' | 'daily_study_tasks'
    sourceId: text('source_id').notNull(),
    subjectId: integer('subject_id').references(() => subjects.id, { onDelete: 'set null' }),
    examId: integer('exam_id').references(() => exams.id, { onDelete: 'set null' }),
    lessonId: integer('lesson_id').references(() => lessons.id, { onDelete: 'set null' }),
    durationMinutes: integer('duration_minutes').notNull().default(0),
    exerciseCountDelta: integer('exercise_count_delta').notNull().default(0),
    label: text('label').notNull().default(''),
    idempotencyKey: text('idempotency_key').notNull(),
    requestHash: text('request_hash'),
    occurredAt: text('occurred_at').notNull().default("(datetime('now'))"),
    activityDateUtc: text('activity_date_utc').notNull(), // UTC YYYY-MM-DD
  },
  (table) => [
    uniqueIndex('learning_activity_events_user_idem_uidx').on(
      table.profileUid,
      table.idempotencyKey
    ),
    index('learning_activity_events_user_date_idx').on(table.profileUid, table.activityDateUtc),
    index('learning_activity_events_user_occurred_idx').on(
      table.profileUid,
      table.occurredAt
    ),
    index('learning_activity_events_source_idx').on(
      table.profileUid,
      table.sourceTable,
      table.sourceId
    ),
    check(
      'learning_activity_events_valid_type',
      sql`${table.activityType} IN ('EXERCISE_ATTEMPT', 'MOCK_EXAM', 'LESSON_STUDY', 'EXAM_REVIEW', 'STUDY_SESSION', 'MANUAL_EXERCISE', 'DAILY_TASK')`
    ),
    check(
      'learning_activity_events_duration_bounds',
      sql`${table.durationMinutes} >= 0 AND ${table.durationMinutes} <= 360`
    ),
    check(
      'learning_activity_events_exercise_delta_bounds',
      sql`${table.exerciseCountDelta} >= 0 AND ${table.exerciseCountDelta} <= 1`
    ),
  ]
);

export const favorites = sqliteTable(
  'favorites',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    itemType: text('item_type').notNull(), // 'EXAM' | 'COURSE' | 'LESSON'
    itemId: integer('item_id').notNull(),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    uniqueIndex('favorites_user_item_uidx').on(table.profileUid, table.itemType, table.itemId),
    index('favorites_profile_idx').on(table.profileUid),
  ]
);

// ============================================================================
// 5. GEMINI AI TUTOR PERSISTENCE
// ============================================================================

export const aiConversations = sqliteTable(
  'ai_conversations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    subjectName: text('subject_name').notNull().default('Mathématiques'),
    dialect: text('dialect').notNull().default('ar'),
    tone: text('tone').notNull().default('socratic'),
    isSaved: integer('is_saved', { mode: 'boolean' }).notNull().default(false),
    messageCount: integer('message_count').notNull().default(0),
    lastMessagePreview: text('last_message_preview').notNull().default(''),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('ai_conversations_profile_idx').on(table.profileUid),
    index('ai_conversations_updated_idx').on(table.updatedAt),
    index('ai_conversations_profile_updated_id_idx').on(
      table.profileUid,
      table.updatedAt,
      table.id
    ),
    index('ai_conversations_profile_saved_idx')
      .on(table.profileUid, table.updatedAt, table.id)
      .where(sql`${table.isSaved} = 1`),
    index('ai_conversations_profile_subject_idx').on(
      table.profileUid,
      table.subjectName,
      table.updatedAt,
      table.id
    ),
    check('ai_conversations_message_count_non_negative', sql`${table.messageCount} >= 0`),
  ]
);

export const aiMessages = sqliteTable(
  'ai_messages',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    conversationId: integer('conversation_id')
      .notNull()
      .references(() => aiConversations.id, { onDelete: 'cascade' }),
    role: text('role').notNull(), // 'user' | 'assistant'
    content: text('content').notNull(),
    structuredJson: text('structured_json', { mode: 'json' }).$type<Record<string, unknown> | null>(),
    attachmentName: text('attachment_name'),
    attachmentMimeType: text('attachment_mime_type'),
    isAiGenerated: integer('is_ai_generated', { mode: 'boolean' }).notNull().default(false),
    feedbackRating: integer('feedback_rating'), // 1 = helpful, -1 = not helpful
    tokenEstimate: integer('token_estimate').notNull().default(0),
    idempotencyKey: text('idempotency_key'),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('ai_messages_conv_idx').on(table.conversationId),
    index('ai_messages_conv_id_desc_idx').on(table.conversationId, table.id),
    index('ai_messages_conv_role_created_idx').on(
      table.conversationId,
      table.role,
      table.createdAt
    ),
    uniqueIndex('ai_messages_conv_role_idempotency_uidx')
      .on(table.conversationId, table.role, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check('ai_messages_valid_role', sql`${table.role} IN ('user', 'assistant')`),
    check(
      'ai_messages_valid_feedback',
      sql`${table.feedbackRating} IS NULL OR ${table.feedbackRating} IN (-1, 1)`
    ),
  ]
);

// ============================================================================
// 6. SUBSCRIPTIONS, PAYMENTS, NOTIFICATIONS & AUDIT LOGS
// ============================================================================

export const subscriptions = sqliteTable(
  'subscriptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    planTier: text('plan_tier').notNull().default('FREE'), // 'FREE' | 'STUDENT_PRO' | 'PREMIUM'
    billingCycle: text('billing_cycle').notNull().default('MONTHLY'), // 'MONTHLY' | 'YEARLY'
    priceDzd: integer('price_dzd').notNull().default(0),
    status: text('status').notNull().default('PENDING_PAYMENT'), // 'PENDING_PAYMENT' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED' | 'FAILED'
    aiDailyLimit: integer('ai_daily_limit').notNull().default(15),
    currentPeriodStart: text('current_period_start').notNull().default("(datetime('now'))"),
    currentPeriodEnd: text('current_period_end'),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('subscriptions_profile_idx').on(table.profileUid),
    index('subscriptions_profile_status_idx').on(table.profileUid, table.status),
    uniqueIndex('subscriptions_one_active_per_user_uidx')
      .on(table.profileUid)
      .where(sql`${table.status} = 'ACTIVE'`),
    check('subscriptions_price_non_negative', sql`${table.priceDzd} >= 0`),
    check(
      'subscriptions_valid_status',
      sql`${table.status} IN ('PENDING_PAYMENT', 'ACTIVE', 'CANCELLED', 'EXPIRED', 'FAILED')`
    ),
    check(
      'subscriptions_valid_plan_tier',
      sql`${table.planTier} IN ('FREE', 'STUDENT_PRO', 'PREMIUM')`
    ),
    check(
      'subscriptions_valid_billing_cycle',
      sql`${table.billingCycle} IN ('MONTHLY', 'YEARLY')`
    ),
  ]
);

export const payments = sqliteTable(
  'payments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    subscriptionId: integer('subscription_id').references(() => subscriptions.id, {
      onDelete: 'set null',
    }),
    paymentPurpose: text('payment_purpose').notNull().default('SUBSCRIPTION'), // 'SUBSCRIPTION' | 'WALLET_TOPUP'
    intendedPlanTier: text('intended_plan_tier'), // 'STUDENT_PRO' | 'PREMIUM' | null
    intendedBillingCycle: text('intended_billing_cycle'), // 'MONTHLY' | 'YEARLY' | null
    amountDzd: integer('amount_dzd').notNull(),
    currency: text('currency').notNull().default('DZD'),
    provider: text('provider').notNull().default('EDAHABIA'), // 'EDAHABIA' | 'CIB' | 'BARIDIMOB' | 'WALLET_DZD'
    externalProvider: text('external_provider').notNull().default('UNCONFIGURED_GATEWAY'), // 'CHARGILY_PAY' | 'CONFIGURED_WEBHOOK_GATEWAY' | 'WALLET_LEDGER' | 'UNCONFIGURED_GATEWAY'
    referenceCode: text('reference_code').notNull().unique(),
    idempotencyKey: text('idempotency_key'),
    providerCheckoutId: text('provider_checkout_id'),
    providerTransactionId: text('provider_transaction_id'),
    checkoutUrl: text('checkout_url'),
    status: text('status').notNull().default('PENDING'), // 'PENDING' | 'COMPLETED' | 'FAILED' | 'CANCELLED'
    failureReason: text('failure_reason'),
    metadataJson: text('metadata_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    settledAt: text('settled_at'),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('payments_profile_idx').on(table.profileUid),
    index('payments_status_idx').on(table.status),
    uniqueIndex('payments_profile_idempotency_uidx')
      .on(table.profileUid, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    uniqueIndex('payments_provider_checkout_uidx')
      .on(table.providerCheckoutId)
      .where(sql`${table.providerCheckoutId} IS NOT NULL`),
    uniqueIndex('payments_provider_tx_uidx')
      .on(table.providerTransactionId)
      .where(sql`${table.providerTransactionId} IS NOT NULL`),
    check('payments_amount_positive', sql`${table.amountDzd} > 0`),
    check(
      'payments_valid_status',
      sql`${table.status} IN ('PENDING', 'COMPLETED', 'FAILED', 'CANCELLED')`
    ),
    check(
      'payments_valid_purpose',
      sql`${table.paymentPurpose} IN ('SUBSCRIPTION', 'WALLET_TOPUP')`
    ),
    check('payments_valid_currency', sql`${table.currency} = 'DZD'`),
  ]
);

export const walletBalances = sqliteTable(
  'wallet_balances',
  {
    profileUid: text('profile_uid').primaryKey(),
    balanceDzd: integer('balance_dzd').notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  }
);

export const walletLedgerEntries = sqliteTable(
  'wallet_ledger_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    paymentId: integer('payment_id').references(() => payments.id, { onDelete: 'restrict' }),
    entryType: text('entry_type').notNull(), // 'TOPUP_CREDIT' | 'SUBSCRIPTION_DEBIT' | 'REFUND_CREDIT' | 'ADJUSTMENT'
    deltaDzd: integer('delta_dzd').notNull(),
    balanceBeforeDzd: integer('balance_before_dzd').notNull(),
    balanceAfterDzd: integer('balance_after_dzd').notNull(),
    currency: text('currency').notNull().default('DZD'),
    referenceCode: text('reference_code').notNull(),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    metadataJson: text('metadata_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('wallet_ledger_profile_idx').on(table.profileUid),
    index('wallet_ledger_payment_idx').on(table.paymentId),
    check('wallet_ledger_balance_after_non_negative', sql`${table.balanceAfterDzd} >= 0`),
    check('wallet_ledger_balance_before_non_negative', sql`${table.balanceBeforeDzd} >= 0`),
    check('wallet_ledger_delta_non_zero', sql`${table.deltaDzd} <> 0`),
    check(
      'wallet_ledger_math_consistent',
      sql`${table.balanceBeforeDzd} + ${table.deltaDzd} = ${table.balanceAfterDzd}`
    ),
    check(
      'wallet_ledger_entries_valid_entry_type',
      sql`${table.entryType} IN ('TOPUP_CREDIT', 'SUBSCRIPTION_DEBIT', 'REFUND_CREDIT', 'ADJUSTMENT', 'ADMIN_ADJUSTMENT')`
    ),
  ]
);

export const paymentWebhookEvents = sqliteTable(
  'payment_webhook_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    paymentId: integer('payment_id').references(() => payments.id, { onDelete: 'set null' }),
    referenceCode: text('reference_code'),
    signatureHash: text('signature_hash').notNull(),
    payloadSha256: text('payload_sha256').notNull(),
    processingStatus: text('processing_status').notNull().default('RECEIVED'), // 'RECEIVED' | 'PROCESSED' | 'REJECTED' | 'IGNORED_DUPLICATE'
    errorMessage: text('error_message'),
    receivedAt: text('received_at').notNull().default("(datetime('now'))"),
    processedAt: text('processed_at'),
  },
  (table) => [
    uniqueIndex('payment_webhook_provider_event_uidx').on(table.provider, table.eventId),
    index('payment_webhook_payment_idx').on(table.paymentId),
  ]
);

export const aiDailyQuotaBuckets = sqliteTable(
  'ai_daily_quota_buckets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    quotaDateUtc: text('quota_date_utc').notNull(), // YYYY-MM-DD in UTC (resets at 00:00:00Z)
    consumedUnits: integer('consumed_units').notNull().default(0),
    reservedUnits: integer('reserved_units').notNull().default(0),
    effectiveLimit: integer('effective_limit').notNull().default(15),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    uniqueIndex('ai_daily_quota_user_date_uidx').on(table.profileUid, table.quotaDateUtc),
    check('ai_daily_quota_consumed_non_negative', sql`${table.consumedUnits} >= 0`),
    check('ai_daily_quota_reserved_non_negative', sql`${table.reservedUnits} >= 0`),
    check('ai_daily_quota_limit_positive', sql`${table.effectiveLimit} > 0`),
  ]
);

export const aiUsageLedger = sqliteTable(
  'ai_usage_ledger',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    reservationToken: text('reservation_token').notNull().unique(),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    quotaDateUtc: text('quota_date_utc').notNull(), // YYYY-MM-DD in UTC
    endpoint: text('endpoint').notNull(),
    idempotencyKey: text('idempotency_key'),
    units: integer('units').notNull().default(1),
    planTier: text('plan_tier').notNull().default('FREE'),
    dailyLimitSnapshot: integer('daily_limit_snapshot').notNull().default(15),
    adminExceptionApplied: integer('admin_exception_applied', { mode: 'boolean' }).notNull().default(false),
    status: text('status').notNull().default('RESERVED'), // 'RESERVED' | 'CONSUMED' | 'RELEASED' | 'EXPIRED'
    failureReason: text('failure_reason'),
    tokenEstimate: integer('token_estimate').notNull().default(0),
    modelName: text('model_name').notNull().default('gemini-4-hydrogen'),
    expiresAt: text('expires_at').notNull(),
    finalizedAt: text('finalized_at'),
    metadataJson: text('metadata_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('ai_usage_ledger_user_date_idx').on(table.profileUid, table.quotaDateUtc),
    index('ai_usage_ledger_status_expires_idx').on(table.status, table.expiresAt),
    uniqueIndex('ai_usage_ledger_idempotency_uidx')
      .on(table.profileUid, table.endpoint, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    check('ai_usage_ledger_units_positive', sql`${table.units} > 0`),
    check('ai_usage_ledger_limit_positive', sql`${table.dailyLimitSnapshot} > 0`),
    check(
      'ai_usage_ledger_valid_status',
      sql`${table.status} IN ('RESERVED', 'CONSUMED', 'RELEASED', 'EXPIRED')`
    ),
  ]
);

export const aiQuotaOverrides = sqliteTable(
  'ai_quota_overrides',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .unique()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    overrideDailyLimit: integer('override_daily_limit'),
    isUnlimited: integer('is_unlimited', { mode: 'boolean' }).notNull().default(false),
    reason: text('reason').notNull().default(''),
    grantedByUid: text('granted_by_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    check(
      'ai_quota_overrides_limit_positive',
      sql`${table.overrideDailyLimit} IS NULL OR ${table.overrideDailyLimit} > 0`
    ),
  ]
);

export const apiRateLimitBuckets = sqliteTable(
  'api_rate_limit_buckets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    bucketKey: text('bucket_key').notNull(),
    windowStart: text('window_start').notNull(),
    expiresAt: text('expires_at').notNull(),
    hitCount: integer('hit_count').notNull().default(1),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    uniqueIndex('api_rate_limit_bucket_window_uidx').on(table.bucketKey, table.windowStart),
    index('api_rate_limit_expires_idx').on(table.expiresAt),
    check('api_rate_limit_hit_count_positive', sql`${table.hitCount} >= 1`),
  ]
);

export const notifications = sqliteTable(
  'notifications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileUid: text('profile_uid')
      .notNull()
      .references(() => profiles.uid, { onDelete: 'cascade' }),
    category: text('category').notNull().default('SYSTEM'), // 'EXAM' | 'STUDY' | 'SUBSCRIPTION' | 'SYSTEM'
    title: text('title').notNull(),
    body: text('body').notNull(),
    isRead: integer('is_read', { mode: 'boolean' }).notNull().default(false),
    linkPage: text('link_page').notNull().default('dashboard'),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('notifications_profile_idx').on(table.profileUid),
    index('notifications_unread_idx').on(table.profileUid, table.isRead),
  ]
);

export const telemetryPerformanceRecords = sqliteTable(
  'telemetry_performance_records',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    metricName: text('metric_name').notNull(),
    metricValue: real('metric_value').notNull(),
    rating: text('rating').notNull(),
    routeId: text('route_id'),
    clientTimestamp: text('client_timestamp'),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('telemetry_metric_name_idx').on(table.metricName),
    index('telemetry_route_id_idx').on(table.routeId),
    index('telemetry_created_at_idx').on(table.createdAt),
    check(
      'telemetry_valid_metric_name',
      sql`${table.metricName} IN ('LCP', 'FCP', 'CLS', 'FID', 'INP', 'TTFB', 'RouteLoad', 'PdfRender')`
    ),
    check(
      'telemetry_valid_rating',
      sql`${table.rating} IN ('good', 'needs-improvement', 'poor')`
    ),
    check('telemetry_value_non_negative', sql`${table.metricValue} >= 0`),
  ]
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    actorUid: text('actor_uid').references(() => profiles.uid, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>().default({}),
    createdAt: text('created_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('audit_logs_actor_idx').on(table.actorUid),
    index('audit_logs_created_idx').on(table.createdAt),
  ]
);

export const schedulerLeases = sqliteTable(
  'scheduler_leases',
  {
    jobName: text('job_name').primaryKey(),
    lockedBy: text('locked_by').notNull(),
    leaseExpiresAt: text('lease_expires_at').notNull(),
    lastStartedAt: text('last_started_at'),
    lastCompletedAt: text('last_completed_at'),
    lastStatus: text('last_status').notNull().default('IDLE'), // 'IDLE' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'
    lastError: text('last_error'),
    runCount: integer('run_count').notNull().default(0),
    updatedAt: text('updated_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('scheduler_leases_expires_idx').on(table.leaseExpiresAt),
    check(
      'scheduler_leases_valid_status',
      sql`${table.lastStatus} IN ('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED')`
    ),
  ]
);

export const schemaMigrations = sqliteTable(
  'schema_migrations',
  {
    version: text('version').primaryKey(),
    filename: text('filename').notNull().unique(),
    checksumSha256: text('checksum_sha256').notNull(),
    executionMs: integer('execution_ms').notNull().default(0),
    appliedAt: text('applied_at').notNull().default("(datetime('now'))"),
  },
  (table) => [
    index('schema_migrations_applied_at_idx').on(table.appliedAt),
    check('schema_migrations_execution_ms_non_negative', sql`${table.executionMs} >= 0`),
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
  learningActivityEvents: many(learningActivityEvents),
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
