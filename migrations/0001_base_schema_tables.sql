-- ============================================================================
-- FAHAMNI Migration 0001 — Initial Base Schema Tables
-- ============================================================================
-- Establishes initial base tables and foreign keys for fresh PostgreSQL deployments.
-- Safe and idempotent using CREATE TABLE IF NOT EXISTS.
-- Subsequent incremental migrations (0004 through 0012) add domain constraints,
-- idempotency keys, and specialized tables.
-- ============================================================================

CREATE TABLE IF NOT EXISTS "profiles" (
	"uid" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL UNIQUE,
	"full_name" text NOT NULL,
	"arabic_name" text DEFAULT '' NOT NULL,
	"role" text DEFAULT 'STUDENT' NOT NULL,
	"avatar_url" text DEFAULT '',
	"preferred_lang" text DEFAULT 'ar' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"tokens_revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "student_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL UNIQUE REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"education_level" text DEFAULT 'BAC' NOT NULL,
	"academic_year" text DEFAULT '3AS' NOT NULL,
	"branch" text DEFAULT 'Sciences Expérimentales' NOT NULL,
	"wilaya" text DEFAULT '16 — Alger Centre' NOT NULL,
	"lycee" text DEFAULT 'Lycée Frantz Fanon' NOT NULL,
	"exam_center" text DEFAULT 'Centre ONEC Alger-Est' NOT NULL,
	"matricule" text DEFAULT '' NOT NULL,
	"phone" text DEFAULT '' NOT NULL,
	"daily_goal_minutes" integer DEFAULT 90 NOT NULL,
	"study_streak_days" integer DEFAULT 0 NOT NULL,
	"target_grade" double precision DEFAULT 16.5 NOT NULL,
	"preferred_dialect" text DEFAULT 'mixte' NOT NULL,
	"pedagogic_style" text DEFAULT 'rigorous' NOT NULL,
	"auto_ocr_bareme" boolean DEFAULT true NOT NULL,
	"dark_formula_mode" boolean DEFAULT false NOT NULL,
	"notifications_json" jsonb DEFAULT '{"onecDates":true,"weeklyAnalytics":true,"ebbinghausReminders":true,"wilayaRankings":false}'::jsonb NOT NULL,
	"credits_dzd" double precision DEFAULT 1250 NOT NULL,
	"plan_tier" text DEFAULT 'FREE' NOT NULL,
	"onboarding_completed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "education_levels" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"arabic_name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "academic_years" (
	"id" serial PRIMARY KEY NOT NULL,
	"level_id" integer NOT NULL REFERENCES "education_levels"("id") ON DELETE CASCADE,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "academic_years_level_code_unique" UNIQUE ("level_id", "code")
);

CREATE TABLE IF NOT EXISTS "branches" (
	"id" serial PRIMARY KEY NOT NULL,
	"level_id" integer NOT NULL REFERENCES "education_levels"("id") ON DELETE CASCADE,
	"code" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"arabic_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "universities" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"arabic_name" text NOT NULL,
	"wilaya" text NOT NULL,
	"city" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "faculties" (
	"id" serial PRIMARY KEY NOT NULL,
	"university_id" integer NOT NULL REFERENCES "universities"("id") ON DELETE CASCADE,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"arabic_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "departments" (
	"id" serial PRIMARY KEY NOT NULL,
	"faculty_id" integer NOT NULL REFERENCES "faculties"("id") ON DELETE CASCADE,
	"code" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"arabic_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "subjects" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"arabic_name" text NOT NULL,
	"branch_id" integer REFERENCES "branches"("id") ON DELETE SET NULL,
	"coefficient" integer DEFAULT 1 NOT NULL,
	"color_token" text DEFAULT 'primary' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "courses" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"subject_id" integer NOT NULL REFERENCES "subjects"("id") ON DELETE CASCADE,
	"branch_id" integer REFERENCES "branches"("id") ON DELETE SET NULL,
	"level_id" integer REFERENCES "education_levels"("id") ON DELETE SET NULL,
	"title" text NOT NULL,
	"arabic_title" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"estimated_minutes" integer DEFAULT 30 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_published" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "lessons" (
	"id" serial PRIMARY KEY NOT NULL,
	"course_id" integer NOT NULL REFERENCES "courses"("id") ON DELETE CASCADE,
	"title" text NOT NULL,
	"arabic_title" text DEFAULT '' NOT NULL,
	"content_markdown" text DEFAULT '' NOT NULL,
	"key_formulas_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"estimated_minutes" integer DEFAULT 20 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_published" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "exercises" (
	"id" serial PRIMARY KEY NOT NULL,
	"subject_id" integer REFERENCES "subjects"("id") ON DELETE SET NULL,
	"branch_id" integer REFERENCES "branches"("id") ON DELETE SET NULL,
	"lesson_id" integer REFERENCES "lessons"("id") ON DELETE SET NULL,
	"exercise_type" text DEFAULT 'MCQ' NOT NULL,
	"difficulty" text DEFAULT 'Medium' NOT NULL,
	"source_tag" text DEFAULT 'BAC ONEC' NOT NULL,
	"prompt_text" text NOT NULL,
	"formula_latex" text DEFAULT '' NOT NULL,
	"options_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"correct_answer" text NOT NULL,
	"explanation_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"trap_tip" text DEFAULT '' NOT NULL,
	"points" double precision DEFAULT 2 NOT NULL,
	"is_published" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"storage_key" text NOT NULL UNIQUE,
	"original_filename" text NOT NULL,
	"mime_type" text DEFAULT 'application/pdf' NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256_checksum" text NOT NULL,
	"uploaded_by_uid" text REFERENCES "profiles"("uid") ON DELETE SET NULL,
	"visibility" text DEFAULT 'AUTHENTICATED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "exams" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL UNIQUE,
	"title" text NOT NULL,
	"arabic_title" text DEFAULT '' NOT NULL,
	"program" text DEFAULT 'BAC' NOT NULL,
	"year" integer NOT NULL,
	"session_label" text DEFAULT 'Session Normale' NOT NULL,
	"level_id" integer REFERENCES "education_levels"("id") ON DELETE SET NULL,
	"subject_id" integer REFERENCES "subjects"("id") ON DELETE SET NULL,
	"branch_id" integer REFERENCES "branches"("id") ON DELETE SET NULL,
	"university_id" integer REFERENCES "universities"("id") ON DELETE SET NULL,
	"faculty_id" integer REFERENCES "faculties"("id") ON DELETE SET NULL,
	"department_id" integer REFERENCES "departments"("id") ON DELETE SET NULL,
	"specialty" text DEFAULT '' NOT NULL,
	"semester" text DEFAULT 'Annuel' NOT NULL,
	"coeff" integer DEFAULT 1 NOT NULL,
	"duration_minutes" integer DEFAULT 210 NOT NULL,
	"difficulty_score" double precision DEFAULT 5 NOT NULL,
	"difficulty_label" text DEFAULT 'Moyenne' NOT NULL,
	"topics_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" text DEFAULT 'ONEC Algérie' NOT NULL,
	"download_count" integer DEFAULT 0 NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"original_document_id" integer REFERENCES "documents"("id") ON DELETE SET NULL,
	"verification_status" text DEFAULT 'UNVERIFIED' NOT NULL,
	"publication_status" text DEFAULT 'DRAFT' NOT NULL,
	"content_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "exam_solutions" (
	"id" serial PRIMARY KEY NOT NULL,
	"exam_id" integer NOT NULL REFERENCES "exams"("id") ON DELETE CASCADE,
	"solution_type" text DEFAULT 'OFFICIAL_MINISTRY' NOT NULL,
	"is_official" boolean DEFAULT true NOT NULL,
	"solution_document_id" integer REFERENCES "documents"("id") ON DELETE SET NULL,
	"verification_status" text DEFAULT 'VERIFIED' NOT NULL,
	"summary_text" text DEFAULT '' NOT NULL,
	"structured_steps_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_uid" text REFERENCES "profiles"("uid") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ai_conversations" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"title" text NOT NULL,
	"subject_name" text DEFAULT 'Général' NOT NULL,
	"dialect" text DEFAULT 'fr' NOT NULL,
	"tone" text DEFAULT 'socratic' NOT NULL,
	"is_saved" boolean DEFAULT false NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"last_message_preview" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ai_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"conversation_id" integer NOT NULL REFERENCES "ai_conversations"("id") ON DELETE CASCADE,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"structured_json" jsonb,
	"attachment_name" text,
	"attachment_mime_type" text,
	"is_ai_generated" boolean DEFAULT false NOT NULL,
	"feedback_rating" integer,
	"token_estimate" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "quizzes" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"subject_id" integer REFERENCES "subjects"("id") ON DELETE SET NULL,
	"level_id" integer REFERENCES "education_levels"("id") ON DELETE SET NULL,
	"quiz_type" text DEFAULT 'DIAGNOSTIC' NOT NULL,
	"duration_minutes" integer DEFAULT 20 NOT NULL,
	"question_ids_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_published" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "quiz_attempts" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"quiz_id" integer REFERENCES "quizzes"("id") ON DELETE SET NULL,
	"exercise_id" integer REFERENCES "exercises"("id") ON DELETE SET NULL,
	"subject_name" text NOT NULL,
	"attempt_type" text DEFAULT 'PRACTICE' NOT NULL,
	"score" double precision NOT NULL,
	"max_score" double precision DEFAULT 20 NOT NULL,
	"accuracy_percent" integer DEFAULT 0 NOT NULL,
	"duration_seconds" integer DEFAULT 0 NOT NULL,
	"weak_topics_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "quiz_answers" (
	"id" serial PRIMARY KEY NOT NULL,
	"attempt_id" integer NOT NULL REFERENCES "quiz_attempts"("id") ON DELETE CASCADE,
	"exercise_id" integer REFERENCES "exercises"("id") ON DELETE SET NULL,
	"selected_answer" text NOT NULL,
	"is_correct" boolean DEFAULT false NOT NULL,
	"time_spent_seconds" integer DEFAULT 0 NOT NULL,
	"ai_feedback" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "mock_exam_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"sujet_number" integer DEFAULT 1 NOT NULL,
	"subject_name" text NOT NULL,
	"wilaya_label" text DEFAULT 'Alger' NOT NULL,
	"planned_duration_seconds" integer DEFAULT 12600 NOT NULL,
	"max_score" double precision DEFAULT 20 NOT NULL,
	"status" text DEFAULT 'IN_PROGRESS' NOT NULL,
	"attempt_id" integer UNIQUE REFERENCES "quiz_attempts"("id") ON DELETE SET NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"submitted_at" timestamp with time zone
);

CREATE TABLE IF NOT EXISTS "mock_exam_grades" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_id" integer NOT NULL REFERENCES "mock_exam_sessions"("id") ON DELETE CASCADE,
	"exercise_id" text NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"score" double precision NOT NULL,
	"max_score" double precision DEFAULT 4 NOT NULL,
	"criteria_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"feedback" text DEFAULT '' NOT NULL,
	"graded_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "student_progress" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"subject_id" integer REFERENCES "subjects"("id") ON DELETE SET NULL,
	"lesson_id" integer REFERENCES "lessons"("id") ON DELETE SET NULL,
	"exam_id" integer REFERENCES "exams"("id") ON DELETE SET NULL,
	"mastery_percent" integer DEFAULT 0 NOT NULL,
	"study_minutes" integer DEFAULT 0 NOT NULL,
	"daily_goal_type" text DEFAULT 'TIME' NOT NULL,
	"daily_goal_target_minutes" integer DEFAULT 90 NOT NULL,
	"daily_goal_target_exercises" integer DEFAULT 5 NOT NULL,
	"status" text DEFAULT 'IN_PROGRESS' NOT NULL,
	"weak_topic_tag" text DEFAULT '' NOT NULL,
	"last_accessed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "daily_study_tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"title" text NOT NULL,
	"category" text DEFAULT 'STUDY_SESSION' NOT NULL,
	"estimated_minutes" integer DEFAULT 20 NOT NULL,
	"is_completed" boolean DEFAULT false NOT NULL,
	"completed_at" timestamp with time zone,
	"task_date" timestamp with time zone DEFAULT now() NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "audit_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"actor_uid" text REFERENCES "profiles"("uid") ON DELETE SET NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"plan_tier" text DEFAULT 'FREE' NOT NULL,
	"billing_cycle" text DEFAULT 'MONTHLY' NOT NULL,
	"price_dzd" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'PENDING_PAYMENT' NOT NULL,
	"ai_daily_limit" integer DEFAULT 15 NOT NULL,
	"current_period_start" timestamp with time zone DEFAULT now() NOT NULL,
	"current_period_end" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "payments" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"subscription_id" integer REFERENCES "subscriptions"("id") ON DELETE SET NULL,
	"payment_purpose" text DEFAULT 'SUBSCRIPTION' NOT NULL,
	"intended_plan_tier" text,
	"intended_billing_cycle" text,
	"amount_dzd" integer NOT NULL,
	"currency" text DEFAULT 'DZD' NOT NULL,
	"provider" text DEFAULT 'EDAHABIA' NOT NULL,
	"external_provider" text DEFAULT 'UNCONFIGURED_GATEWAY' NOT NULL,
	"reference_code" text NOT NULL UNIQUE,
	"idempotency_key" text,
	"provider_checkout_id" text,
	"provider_transaction_id" text,
	"checkout_url" text,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"failure_reason" text,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"category" text DEFAULT 'SYSTEM' NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"is_read" boolean DEFAULT false NOT NULL,
	"link_page" text DEFAULT 'dashboard' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "favorites" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"item_type" text NOT NULL,
	"item_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "favorites_user_item_uidx" ON "favorites" ("profile_uid", "item_type", "item_id");
