-- ============================================================================
-- FAHAMNI Migration 0004 — Atomic Database Operations & Structural Invariants
-- ============================================================================
-- This migration is safe to execute on existing production databases.
-- Section 1 performs idempotent data deduplication & normalization (backfill)
-- BEFORE Section 2 adds unique indexes, check constraints, idempotency columns,
-- and the daily_goal_milestones table.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- SECTION 1: IDEMPOTENT DATA BACKFILL & DEDUPLICATION
-- ----------------------------------------------------------------------------

-- 1.1 Backfill missing student_profiles for any existing profiles rows
INSERT INTO student_profiles (profile_uid, matricule, onboarding_completed)
SELECT
  p.uid,
  'ALG-3AS-' || UPPER(COALESCE(NULLIF(LEFT(regexp_replace(p.uid, '[^a-zA-Z0-9]', '', 'g'), 4), ''), '8492')),
  false
FROM profiles p
LEFT JOIN student_profiles sp ON sp.profile_uid = p.uid
WHERE sp.id IS NULL
ON CONFLICT (profile_uid) DO NOTHING;

-- 1.2 Normalize out-of-range numeric values prior to CHECK constraints
UPDATE profiles
SET role = 'STUDENT'
WHERE role NOT IN ('STUDENT', 'ADMIN');

UPDATE student_profiles
SET study_streak_days = GREATEST(0, study_streak_days),
    daily_goal_minutes = GREATEST(15, daily_goal_minutes),
    credits_dzd = GREATEST(0, credits_dzd)
WHERE study_streak_days < 0 OR daily_goal_minutes <= 0 OR credits_dzd < 0;

UPDATE quiz_attempts
SET max_score = GREATEST(1, max_score),
    score = LEAST(GREATEST(0, score), GREATEST(1, max_score)),
    accuracy_percent = LEAST(100, GREATEST(0, accuracy_percent)),
    duration_seconds = GREATEST(0, duration_seconds)
WHERE score < 0 OR max_score <= 0 OR score > max_score
   OR accuracy_percent < 0 OR accuracy_percent > 100
   OR duration_seconds < 0;

UPDATE student_progress
SET mastery_percent = LEAST(100, GREATEST(0, mastery_percent)),
    study_minutes = GREATEST(0, study_minutes)
WHERE mastery_percent < 0 OR mastery_percent > 100 OR study_minutes < 0;

UPDATE daily_study_tasks
SET estimated_minutes = GREATEST(5, estimated_minutes)
WHERE estimated_minutes <= 0;

UPDATE ai_conversations
SET message_count = GREATEST(0, message_count)
WHERE message_count < 0;

UPDATE ai_messages
SET feedback_rating = NULL
WHERE feedback_rating IS NOT NULL AND feedback_rating NOT IN (-1, 1);

-- 1.3 Deduplicate exam_solutions per (exam_id, is_official), preserving newest linked solution
DELETE FROM exam_solutions es
USING (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY exam_id, is_official
           ORDER BY (solution_document_id IS NOT NULL) DESC, created_at DESC, id DESC
         ) AS rn
  FROM exam_solutions
) dup
WHERE es.id = dup.id AND dup.rn > 1;

-- 1.4 Deduplicate subject-level student_progress (merging summed study_minutes & peak mastery)
WITH ranked_subject AS (
  SELECT
    id,
    profile_uid,
    subject_id,
    SUM(study_minutes) OVER (PARTITION BY profile_uid, subject_id) AS merged_minutes,
    MAX(mastery_percent) OVER (PARTITION BY profile_uid, subject_id) AS merged_mastery,
    ROW_NUMBER() OVER (
      PARTITION BY profile_uid, subject_id
      ORDER BY updated_at DESC, id DESC
    ) AS rn
  FROM student_progress
  WHERE subject_id IS NOT NULL AND exam_id IS NULL AND lesson_id IS NULL
),
updated_survivor AS (
  UPDATE student_progress sp
  SET study_minutes = r.merged_minutes,
      mastery_percent = r.merged_mastery
  FROM ranked_subject r
  WHERE sp.id = r.id AND r.rn = 1
)
DELETE FROM student_progress sp
USING ranked_subject r
WHERE sp.id = r.id AND r.rn > 1;

-- 1.5 Deduplicate exam-level student_progress per (profile_uid, exam_id)
WITH ranked_exam AS (
  SELECT
    id,
    SUM(study_minutes) OVER (PARTITION BY profile_uid, exam_id) AS merged_minutes,
    MAX(mastery_percent) OVER (PARTITION BY profile_uid, exam_id) AS merged_mastery,
    ROW_NUMBER() OVER (
      PARTITION BY profile_uid, exam_id
      ORDER BY (status = 'MASTERED') DESC, updated_at DESC, id DESC
    ) AS rn
  FROM student_progress
  WHERE exam_id IS NOT NULL
),
updated_survivor AS (
  UPDATE student_progress sp
  SET study_minutes = r.merged_minutes,
      mastery_percent = r.merged_mastery
  FROM ranked_exam r
  WHERE sp.id = r.id AND r.rn = 1
)
DELETE FROM student_progress sp
USING ranked_exam r
WHERE sp.id = r.id AND r.rn > 1;

-- 1.6 Deduplicate lesson-level student_progress per (profile_uid, lesson_id)
WITH ranked_lesson AS (
  SELECT
    id,
    SUM(study_minutes) OVER (PARTITION BY profile_uid, lesson_id) AS merged_minutes,
    MAX(mastery_percent) OVER (PARTITION BY profile_uid, lesson_id) AS merged_mastery,
    ROW_NUMBER() OVER (
      PARTITION BY profile_uid, lesson_id
      ORDER BY (status IN ('MASTERED', 'COMPLETED')) DESC, updated_at DESC, id DESC
    ) AS rn
  FROM student_progress
  WHERE lesson_id IS NOT NULL
),
updated_survivor AS (
  UPDATE student_progress sp
  SET study_minutes = r.merged_minutes,
      mastery_percent = r.merged_mastery
  FROM ranked_lesson r
  WHERE sp.id = r.id AND r.rn = 1
)
DELETE FROM student_progress sp
USING ranked_lesson r
WHERE sp.id = r.id AND r.rn > 1;

-- 1.7 Deduplicate DAILY_GOAL_CONFIG rows per profile_uid (keep most recently updated)
DELETE FROM student_progress sp
USING (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY profile_uid
           ORDER BY updated_at DESC, id DESC
         ) AS rn
  FROM student_progress
  WHERE weak_topic_tag = 'DAILY_GOAL_CONFIG'
) dup
WHERE sp.id = dup.id AND dup.rn > 1;

-- 1.8 Deduplicate starter daily_study_tasks per (profile_uid, task_date, sort_order < 10)
DELETE FROM daily_study_tasks dt
USING (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY profile_uid, task_date, sort_order
           ORDER BY is_completed DESC, updated_at DESC, id ASC
         ) AS rn
  FROM daily_study_tasks
  WHERE sort_order < 10
) dup
WHERE dt.id = dup.id AND dup.rn > 1;

-- ----------------------------------------------------------------------------
-- SECTION 2: SCHEMA CHANGES, IDEMPOTENCY COLUMNS & CONSTRAINTS
-- ----------------------------------------------------------------------------

ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE quiz_attempts
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE student_progress
  ADD COLUMN IF NOT EXISTS idempotency_key text;

ALTER TABLE ai_messages
  ADD COLUMN IF NOT EXISTS idempotency_key text;

CREATE TABLE IF NOT EXISTS daily_goal_milestones (
  id serial PRIMARY KEY,
  profile_uid text NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  milestone_date_utc text NOT NULL,
  goal_type text NOT NULL DEFAULT 'TIME',
  target_value integer NOT NULL,
  achieved_value integer NOT NULL,
  streak_after integer NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT daily_goal_milestones_positive_vals CHECK (
    target_value > 0 AND achieved_value >= 0 AND streak_after >= 1
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS daily_goal_milestones_user_date_uidx
  ON daily_goal_milestones (profile_uid, milestone_date_utc);

-- Backfill today's already-awarded goal notifications into daily_goal_milestones
-- so students who already reached today's goal before migration are not double-credited.
INSERT INTO daily_goal_milestones (
  profile_uid,
  milestone_date_utc,
  goal_type,
  target_value,
  achieved_value,
  streak_after,
  created_at
)
SELECT DISTINCT ON (n.profile_uid, to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'))
  n.profile_uid,
  to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
  'TIME',
  GREATEST(15, COALESCE(sp.daily_goal_minutes, 90)),
  GREATEST(15, COALESCE(sp.daily_goal_minutes, 90)),
  GREATEST(1, COALESCE(sp.study_streak_days, 1)),
  n.created_at
FROM notifications n
LEFT JOIN student_profiles sp ON sp.profile_uid = n.profile_uid
WHERE n.title = 'Objectif d’étude quotidien atteint'
ORDER BY n.profile_uid, to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), n.created_at ASC
ON CONFLICT (profile_uid, milestone_date_utc) DO NOTHING;

-- Partial & composite unique indexes enforcing structural invariants
CREATE UNIQUE INDEX IF NOT EXISTS documents_uploader_idempotency_uidx
  ON documents (uploaded_by_uid, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS exam_solutions_exam_official_uidx
  ON exam_solutions (exam_id, is_official);

CREATE UNIQUE INDEX IF NOT EXISTS quiz_attempts_profile_idempotency_uidx
  ON quiz_attempts (profile_uid, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS student_progress_subject_uidx
  ON student_progress (profile_uid, subject_id)
  WHERE subject_id IS NOT NULL AND exam_id IS NULL AND lesson_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS student_progress_exam_uidx
  ON student_progress (profile_uid, exam_id)
  WHERE exam_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS student_progress_lesson_uidx
  ON student_progress (profile_uid, lesson_id)
  WHERE lesson_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS student_progress_goal_config_uidx
  ON student_progress (profile_uid)
  WHERE weak_topic_tag = 'DAILY_GOAL_CONFIG';

CREATE UNIQUE INDEX IF NOT EXISTS student_progress_idempotency_uidx
  ON student_progress (profile_uid, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS daily_study_tasks_starter_uidx
  ON daily_study_tasks (profile_uid, task_date, sort_order)
  WHERE sort_order < 10;

CREATE UNIQUE INDEX IF NOT EXISTS ai_messages_conv_role_idempotency_uidx
  ON ai_messages (conversation_id, role, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Domain CHECK constraints (idempotent creation)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_valid_role') THEN
    ALTER TABLE profiles ADD CONSTRAINT profiles_valid_role CHECK (role IN ('STUDENT', 'ADMIN'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_profiles_credits_non_negative') THEN
    ALTER TABLE student_profiles ADD CONSTRAINT student_profiles_credits_non_negative CHECK (credits_dzd >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_profiles_streak_non_negative') THEN
    ALTER TABLE student_profiles ADD CONSTRAINT student_profiles_streak_non_negative CHECK (study_streak_days >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_profiles_daily_goal_positive') THEN
    ALTER TABLE student_profiles ADD CONSTRAINT student_profiles_daily_goal_positive CHECK (daily_goal_minutes > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documents_size_positive') THEN
    ALTER TABLE documents ADD CONSTRAINT documents_size_positive CHECK (size_bytes > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quiz_attempts_score_bounds') THEN
    ALTER TABLE quiz_attempts ADD CONSTRAINT quiz_attempts_score_bounds CHECK (score >= 0 AND max_score > 0 AND score <= max_score);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quiz_attempts_accuracy_bounds') THEN
    ALTER TABLE quiz_attempts ADD CONSTRAINT quiz_attempts_accuracy_bounds CHECK (accuracy_percent >= 0 AND accuracy_percent <= 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'quiz_attempts_duration_non_negative') THEN
    ALTER TABLE quiz_attempts ADD CONSTRAINT quiz_attempts_duration_non_negative CHECK (duration_seconds >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_progress_mastery_bounds') THEN
    ALTER TABLE student_progress ADD CONSTRAINT student_progress_mastery_bounds CHECK (mastery_percent >= 0 AND mastery_percent <= 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'student_progress_study_minutes_non_negative') THEN
    ALTER TABLE student_progress ADD CONSTRAINT student_progress_study_minutes_non_negative CHECK (study_minutes >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'daily_study_tasks_minutes_positive') THEN
    ALTER TABLE daily_study_tasks ADD CONSTRAINT daily_study_tasks_minutes_positive CHECK (estimated_minutes > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_conversations_message_count_non_negative') THEN
    ALTER TABLE ai_conversations ADD CONSTRAINT ai_conversations_message_count_non_negative CHECK (message_count >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_messages_valid_role') THEN
    ALTER TABLE ai_messages ADD CONSTRAINT ai_messages_valid_role CHECK (role IN ('user', 'assistant'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_messages_valid_feedback') THEN
    ALTER TABLE ai_messages ADD CONSTRAINT ai_messages_valid_feedback CHECK (feedback_rating IS NULL OR feedback_rating IN (-1, 1));
  END IF;
END $$;

COMMIT;
