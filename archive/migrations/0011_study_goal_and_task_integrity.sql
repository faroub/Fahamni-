-- Migration 0011: Study Goal Schedule & Daily Task Credit Integrity
-- Strictly additive, idempotent, and non-destructive.
--
-- 1. Adds immutable credit snapshots (`credited_minutes`, `credited_exercise_delta`) to
--    `daily_study_tasks` so editing a completed task can never retroactively inflate
--    historical study statistics and task credits remain bounded.
-- 2. Adds `daily_goal_schedules` to persist effective-dated daily study goals per student
--    (UTC YYYY-MM-DD), freezing today's and historical targets when a student edits their
--    daily goal so changes apply starting the next UTC day without retroactively granting
--    today's milestone or invalidating historical milestones.

ALTER TABLE daily_study_tasks
  ADD COLUMN IF NOT EXISTS credited_minutes INTEGER NOT NULL DEFAULT 0;

ALTER TABLE daily_study_tasks
  ADD COLUMN IF NOT EXISTS credited_exercise_delta INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'daily_study_tasks_credited_minutes_bounds'
  ) THEN
    ALTER TABLE daily_study_tasks
      ADD CONSTRAINT daily_study_tasks_credited_minutes_bounds
      CHECK (credited_minutes >= 0 AND credited_minutes <= 60);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'daily_study_tasks_credited_ex_delta_bounds'
  ) THEN
    ALTER TABLE daily_study_tasks
      ADD CONSTRAINT daily_study_tasks_credited_ex_delta_bounds
      CHECK (credited_exercise_delta IN (0, 1));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS daily_goal_schedules (
  id SERIAL PRIMARY KEY,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  effective_from_date_utc TEXT NOT NULL,
  goal_type TEXT NOT NULL DEFAULT 'TIME',
  target_minutes INTEGER NOT NULL DEFAULT 90,
  target_exercises INTEGER NOT NULL DEFAULT 5,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT daily_goal_schedules_valid_type CHECK (goal_type IN ('TIME', 'EXERCISES')),
  CONSTRAINT daily_goal_schedules_target_minutes_bounds CHECK (target_minutes >= 15 AND target_minutes <= 480),
  CONSTRAINT daily_goal_schedules_target_exercises_bounds CHECK (target_exercises >= 1 AND target_exercises <= 50),
  CONSTRAINT daily_goal_schedules_valid_date CHECK (effective_from_date_utc ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS daily_goal_schedules_user_date_uidx
  ON daily_goal_schedules (profile_uid, effective_from_date_utc);

CREATE INDEX IF NOT EXISTS daily_goal_schedules_user_idx
  ON daily_goal_schedules (profile_uid);
