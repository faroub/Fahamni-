-- TASK 08: Learning Analytics Single Source of Truth Ledger
-- Preserves all existing historical rows untouched; adds idempotent learning_activity_events
-- ledger and aligns default study_streak_days for newly created accounts to 0.

ALTER TABLE student_profiles
  ALTER COLUMN study_streak_days SET DEFAULT 0;

CREATE TABLE IF NOT EXISTS learning_activity_events (
  id SERIAL PRIMARY KEY,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  activity_type TEXT NOT NULL,
  source_table TEXT NOT NULL,
  source_id TEXT NOT NULL,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
  exam_id INTEGER REFERENCES exams(id) ON DELETE SET NULL,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 0,
  exercise_count_delta INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activity_date_utc TEXT NOT NULL,
  CONSTRAINT learning_activity_events_valid_type CHECK (
    activity_type IN (
      'EXERCISE_ATTEMPT',
      'MOCK_EXAM',
      'LESSON_STUDY',
      'EXAM_REVIEW',
      'STUDY_SESSION',
      'MANUAL_EXERCISE',
      'DAILY_TASK'
    )
  ),
  CONSTRAINT learning_activity_events_duration_bounds CHECK (
    duration_minutes >= 0 AND duration_minutes <= 360
  ),
  CONSTRAINT learning_activity_events_exercise_delta_bounds CHECK (
    exercise_count_delta >= 0 AND exercise_count_delta <= 1
  )
);

CREATE TABLE IF NOT EXISTS learning_activity_records (
  id SERIAL PRIMARY KEY,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  record_date TIMESTAMPTZ NOT NULL,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
  subject_name TEXT NOT NULL DEFAULT 'Général',
  actual_study_minutes INTEGER NOT NULL DEFAULT 0,
  estimated_ai_minutes INTEGER NOT NULL DEFAULT 0,
  exercises_completed INTEGER NOT NULL DEFAULT 0,
  points_earned DOUBLE PRECISION NOT NULL DEFAULT 0,
  max_points_possible DOUBLE PRECISION NOT NULL DEFAULT 0,
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT learning_activity_records_uid_date_subject_unique UNIQUE (profile_uid, record_date, subject_name)
);

CREATE UNIQUE INDEX IF NOT EXISTS learning_activity_events_user_idem_uidx
  ON learning_activity_events (profile_uid, idempotency_key);

CREATE INDEX IF NOT EXISTS learning_activity_events_user_date_idx
  ON learning_activity_events (profile_uid, activity_date_utc);

CREATE INDEX IF NOT EXISTS learning_activity_events_user_occurred_idx
  ON learning_activity_events (profile_uid, occurred_at DESC);

CREATE INDEX IF NOT EXISTS learning_activity_events_source_idx
  ON learning_activity_events (profile_uid, source_table, source_id);
