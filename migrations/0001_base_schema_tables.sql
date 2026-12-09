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
	"role" text DEFAULT 'STUDENT' NOT NULL,
	"avatar_url" text DEFAULT '' NOT NULL,
	"preferred_lang" text DEFAULT 'ar' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "student_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL UNIQUE REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"matricule" text NOT NULL UNIQUE,
	"wilaya_code" text DEFAULT '16' NOT NULL,
	"wilaya_name" text DEFAULT '16 — Alger' NOT NULL,
	"lycee_name" text DEFAULT 'Lycée Frantz Fanon' NOT NULL,
	"target_bac_year" integer DEFAULT 2025 NOT NULL,
	"study_streak_days" integer DEFAULT 0 NOT NULL,
	"daily_goal_minutes" integer DEFAULT 90 NOT NULL,
	"preferred_tutor_style" text DEFAULT 'SOCRATIC' NOT NULL,
	"plan_tier" text DEFAULT 'FREE' NOT NULL,
	"credits_dzd" double precision DEFAULT 0 NOT NULL,
	"onboarding_completed" boolean DEFAULT false NOT NULL,
	"notifications_json" jsonb DEFAULT '{"onecDates":true,"weeklyAnalytics":true,"ebbinghausReminders":true,"wilayaRankings":false}'::jsonb NOT NULL,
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

CREATE TABLE IF NOT EXISTS "faculties" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL UNIQUE,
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

CREATE TABLE IF NOT EXISTS "universities" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"arabic_name" text NOT NULL,
	"wilaya" text NOT NULL,
	"city" text NOT NULL,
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
	"is_official" boolean DEFAULT false NOT NULL,
	"solution_document_id" integer REFERENCES "documents"("id") ON DELETE SET NULL,
	"verification_status" text DEFAULT 'UNVERIFIED' NOT NULL,
	"summary_text" text DEFAULT '' NOT NULL,
	"structured_steps_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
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
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "quiz_attempts" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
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
	"feedback_text" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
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

CREATE TABLE IF NOT EXISTS "subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"plan_tier" text NOT NULL,
	"billing_cycle" text DEFAULT 'MONTHLY' NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"price_dzd" double precision NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "payments" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"reference_code" text NOT NULL UNIQUE,
	"payment_purpose" text NOT NULL,
	"payment_method" text NOT NULL,
	"amount_dzd" double precision NOT NULL,
	"currency" text DEFAULT 'DZD' NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"external_provider" text DEFAULT 'CHARGILY_PAY' NOT NULL,
	"provider_checkout_id" text,
	"provider_transaction_id" text,
	"checkout_url" text,
	"intended_plan_tier" text,
	"intended_billing_cycle" text,
	"failure_reason" text,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "payment_webhook_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"reference_code" text NOT NULL,
	"signature_hash" text NOT NULL,
	"payload_sha256" text NOT NULL,
	"processed_status" text NOT NULL,
	"processing_message" text DEFAULT '' NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_webhook_events_provider_event_unique" UNIQUE ("provider", "event_id")
);

CREATE TABLE IF NOT EXISTS "learning_activity_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"record_date" timestamp with time zone NOT NULL,
	"subject_id" integer REFERENCES "subjects"("id") ON DELETE SET NULL,
	"subject_name" text DEFAULT 'Général' NOT NULL,
	"actual_study_minutes" integer DEFAULT 0 NOT NULL,
	"estimated_ai_minutes" integer DEFAULT 0 NOT NULL,
	"exercises_completed" integer DEFAULT 0 NOT NULL,
	"points_earned" double precision DEFAULT 0 NOT NULL,
	"max_points_possible" double precision DEFAULT 0 NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "learning_activity_records_uid_date_subject_unique" UNIQUE ("profile_uid", "record_date", "subject_name")
);

CREATE TABLE IF NOT EXISTS "ai_daily_quota_buckets" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"usage_date" timestamp with time zone NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"reserved_count" integer DEFAULT 0 NOT NULL,
	"last_request_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_daily_quota_buckets_uid_date_unique" UNIQUE ("profile_uid", "usage_date")
);

CREATE TABLE IF NOT EXISTS "ai_quota_overrides" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"override_daily_limit" integer NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"granted_by_uid" text REFERENCES "profiles"("uid") ON DELETE SET NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_quota_overrides_uid_unique" UNIQUE ("profile_uid")
);

CREATE TABLE IF NOT EXISTS "ai_usage_ledger" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"endpoint" text NOT NULL,
	"units_consumed" integer DEFAULT 1 NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "api_rate_limit_buckets" (
	"id" serial PRIMARY KEY NOT NULL,
	"bucket_key" text NOT NULL UNIQUE,
	"hit_count" integer DEFAULT 1 NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);

CREATE TABLE IF NOT EXISTS "wallet_ledger_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"entry_type" text NOT NULL,
	"amount_dzd" double precision NOT NULL,
	"balance_after_dzd" double precision NOT NULL,
	"reference_code" text NOT NULL,
	"description" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"category" text DEFAULT 'SYSTEM' NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"is_read" boolean DEFAULT false NOT NULL,
	"link" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "favorites" (
	"id" serial PRIMARY KEY NOT NULL,
	"profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
	"item_type" text NOT NULL,
	"item_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
