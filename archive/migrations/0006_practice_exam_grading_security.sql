-- TASK 06: Practice, Exam & Grading Security Migration
-- Adds server-authoritative mock examination session tracking and verified per-exercise grades
-- so mock exam scores, durations, and ownership are enforced server-side and finalized at most once.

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
  "submitted_at" timestamp with time zone,
  CONSTRAINT "mock_exam_sessions_valid_sujet" CHECK ("sujet_number" IN (1, 2)),
  CONSTRAINT "mock_exam_sessions_valid_status" CHECK ("status" IN ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED')),
  CONSTRAINT "mock_exam_sessions_valid_duration" CHECK ("planned_duration_seconds" >= 300 AND "planned_duration_seconds" <= 18000),
  CONSTRAINT "mock_exam_sessions_valid_max_score" CHECK ("max_score" > 0 AND "max_score" <= 20)
);

CREATE INDEX IF NOT EXISTS "mock_exam_sessions_profile_idx" ON "mock_exam_sessions" ("profile_uid");
CREATE INDEX IF NOT EXISTS "mock_exam_sessions_status_idx" ON "mock_exam_sessions" ("profile_uid", "status");

CREATE TABLE IF NOT EXISTS "mock_exam_grades" (
  "id" serial PRIMARY KEY NOT NULL,
  "session_id" integer NOT NULL REFERENCES "mock_exam_sessions"("id") ON DELETE CASCADE,
  "profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "exercise_id" text NOT NULL,
  "score" double precision NOT NULL,
  "max_score" double precision NOT NULL,
  "criteria_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "feedback_text" text DEFAULT '' NOT NULL,
  "graded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mock_exam_grades_score_bounds" CHECK ("score" >= 0 AND "max_score" > 0 AND "score" <= "max_score" AND "max_score" <= 20)
);

CREATE INDEX IF NOT EXISTS "mock_exam_grades_session_idx" ON "mock_exam_grades" ("session_id");
CREATE INDEX IF NOT EXISTS "mock_exam_grades_profile_idx" ON "mock_exam_grades" ("profile_uid");
CREATE UNIQUE INDEX IF NOT EXISTS "mock_exam_grades_session_exercise_uidx" ON "mock_exam_grades" ("session_id", "exercise_id");

CREATE TABLE IF NOT EXISTS "ai_daily_quota_buckets" (
  "id" serial PRIMARY KEY NOT NULL,
  "profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "quota_date_utc" text NOT NULL,
  "consumed_units" integer DEFAULT 0 NOT NULL,
  "reserved_units" integer DEFAULT 0 NOT NULL,
  "effective_limit" integer DEFAULT 15 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ai_daily_quota_buckets_uid_date_unique" UNIQUE ("profile_uid", "quota_date_utc")
);

CREATE TABLE IF NOT EXISTS "ai_quota_overrides" (
  "id" serial PRIMARY KEY NOT NULL,
  "profile_uid" text NOT NULL UNIQUE REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "override_daily_limit" integer,
  "is_unlimited" boolean DEFAULT false NOT NULL,
  "reason" text DEFAULT '' NOT NULL,
  "granted_by_uid" text REFERENCES "profiles"("uid") ON DELETE SET NULL,
  "expires_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "ai_usage_ledger" (
  "id" serial PRIMARY KEY NOT NULL,
  "reservation_token" text NOT NULL UNIQUE,
  "profile_uid" text NOT NULL REFERENCES "profiles"("uid") ON DELETE CASCADE,
  "quota_date_utc" text NOT NULL,
  "endpoint" text NOT NULL,
  "idempotency_key" text,
  "units" integer DEFAULT 1 NOT NULL,
  "plan_tier" text DEFAULT 'FREE' NOT NULL,
  "daily_limit_snapshot" integer DEFAULT 15 NOT NULL,
  "admin_exception_applied" boolean DEFAULT false NOT NULL,
  "status" text DEFAULT 'RESERVED' NOT NULL,
  "failure_reason" text,
  "token_estimate" integer DEFAULT 0 NOT NULL,
  "model_name" text DEFAULT 'gemini-4-hydrogen' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "finalized_at" timestamp with time zone,
  "metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
