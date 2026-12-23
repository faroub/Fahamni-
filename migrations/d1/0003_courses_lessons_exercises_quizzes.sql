-- Migration 0003: Courses, lessons, exercises, quizzes
-- SQLite / D1 compatible

-- Courses
CREATE TABLE IF NOT EXISTS courses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  level_id INTEGER REFERENCES education_levels(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  arabic_title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  estimated_minutes INTEGER NOT NULL DEFAULT 45,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS courses_subject_idx ON courses(subject_id);

-- Lessons
CREATE TABLE IF NOT EXISTS lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  arabic_title TEXT NOT NULL DEFAULT '',
  content_markdown TEXT NOT NULL DEFAULT '',
  key_formulas_json TEXT NOT NULL DEFAULT '[]',
  estimated_minutes INTEGER NOT NULL DEFAULT 20,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS lessons_course_idx ON lessons(course_id);

-- Exercises
CREATE TABLE IF NOT EXISTS exercises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
  exercise_type TEXT NOT NULL DEFAULT 'MCQ',
  difficulty TEXT NOT NULL DEFAULT 'Medium',
  source_tag TEXT NOT NULL DEFAULT 'BAC ONEC',
  prompt_text TEXT NOT NULL,
  formula_latex TEXT NOT NULL DEFAULT '',
  options_json TEXT NOT NULL DEFAULT '[]',
  correct_answer TEXT NOT NULL,
  explanation_json TEXT NOT NULL DEFAULT '{}',
  trap_tip TEXT NOT NULL DEFAULT '',
  points REAL NOT NULL DEFAULT 2,
  is_published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS exercises_subject_idx ON exercises(subject_id);

-- Quizzes
CREATE TABLE IF NOT EXISTS quizzes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
  level_id INTEGER REFERENCES education_levels(id) ON DELETE SET NULL,
  quiz_type TEXT NOT NULL DEFAULT 'DIAGNOSTIC',
  duration_minutes INTEGER NOT NULL DEFAULT 20,
  question_ids_json TEXT NOT NULL DEFAULT '[]',
  is_published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS quizzes_subject_idx ON quizzes(subject_id);

-- Quiz attempts
CREATE TABLE IF NOT EXISTS quiz_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  quiz_id INTEGER REFERENCES quizzes(id) ON DELETE SET NULL,
  subject_name TEXT NOT NULL,
  attempt_type TEXT NOT NULL DEFAULT 'PRACTICE',
  score REAL NOT NULL DEFAULT 0,
  max_score REAL NOT NULL DEFAULT 20,
  accuracy_percent INTEGER NOT NULL DEFAULT 0,
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  weak_topics_json TEXT NOT NULL DEFAULT '[]',
  idempotency_key TEXT,
  completed_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (score >= 0 AND max_score > 0 AND score <= max_score),
  CHECK (accuracy_percent >= 0 AND accuracy_percent <= 100),
  CHECK (duration_seconds >= 0)
);

CREATE INDEX IF NOT EXISTS quiz_attempts_profile_idx ON quiz_attempts(profile_uid);
CREATE INDEX IF NOT EXISTS quiz_attempts_completed_idx ON quiz_attempts(completed_at);
CREATE UNIQUE INDEX IF NOT EXISTS quiz_attempts_profile_idempotency_uidx
  ON quiz_attempts(profile_uid, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Quiz answers
CREATE TABLE IF NOT EXISTS quiz_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id INTEGER NOT NULL REFERENCES quiz_attempts(id) ON DELETE CASCADE,
  exercise_id INTEGER REFERENCES exercises(id) ON DELETE SET NULL,
  selected_answer TEXT NOT NULL,
  is_correct INTEGER NOT NULL DEFAULT 0,
  time_spent_seconds INTEGER NOT NULL DEFAULT 0,
  ai_feedback TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS quiz_answers_attempt_idx ON quiz_answers(attempt_id);

-- Mock exam sessions
CREATE TABLE IF NOT EXISTS mock_exam_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  sujet_number INTEGER NOT NULL DEFAULT 1,
  subject_name TEXT NOT NULL,
  wilaya_label TEXT NOT NULL DEFAULT 'Alger',
  planned_duration_seconds INTEGER NOT NULL DEFAULT 12600,
  max_score REAL NOT NULL DEFAULT 20,
  status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
  attempt_id INTEGER UNIQUE REFERENCES quiz_attempts(id) ON DELETE SET NULL,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  submitted_at TEXT,
  CHECK (sujet_number IN (1, 2)),
  CHECK (status IN ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED')),
  CHECK (planned_duration_seconds >= 300 AND planned_duration_seconds <= 18000),
  CHECK (max_score > 0 AND max_score <= 20)
);

CREATE INDEX IF NOT EXISTS mock_exam_sessions_profile_idx ON mock_exam_sessions(profile_uid);
CREATE INDEX IF NOT EXISTS mock_exam_sessions_status_idx ON mock_exam_sessions(profile_uid, status);

-- Mock exam grades
CREATE TABLE IF NOT EXISTS mock_exam_grades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES mock_exam_sessions(id) ON DELETE CASCADE,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  exercise_id TEXT NOT NULL,
  score REAL NOT NULL,
  max_score REAL NOT NULL,
  criteria_json TEXT NOT NULL DEFAULT '[]',
  feedback TEXT NOT NULL DEFAULT '',
  graded_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (session_id, exercise_id),
  CHECK (score >= 0 AND max_score > 0 AND score <= max_score AND max_score <= 20)
);

CREATE INDEX IF NOT EXISTS mock_exam_grades_session_idx ON mock_exam_grades(session_id);
CREATE INDEX IF NOT EXISTS mock_exam_grades_profile_idx ON mock_exam_grades(profile_uid);

-- Student progress
CREATE TABLE IF NOT EXISTS student_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
  lesson_id INTEGER REFERENCES lessons(id) ON DELETE SET NULL,
  exam_id INTEGER REFERENCES exams(id) ON DELETE SET NULL,
  mastery_percent INTEGER NOT NULL DEFAULT 0,
  study_minutes INTEGER NOT NULL DEFAULT 0,
  daily_goal_type TEXT NOT NULL DEFAULT 'TIME',
  daily_goal_target_minutes INTEGER NOT NULL DEFAULT 90,
  daily_goal_target_exercises INTEGER NOT NULL DEFAULT 5,
  status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
  weak_topic_tag TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  last_accessed_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (mastery_percent >= 0 AND mastery_percent <= 100),
  CHECK (study_minutes >= 0)
);

CREATE INDEX IF NOT EXISTS student_progress_profile_idx ON student_progress(profile_uid);
CREATE INDEX IF NOT EXISTS student_progress_exam_idx ON student_progress(profile_uid, exam_id);
CREATE INDEX IF NOT EXISTS student_progress_lesson_idx ON student_progress(profile_uid, lesson_id);
CREATE UNIQUE INDEX IF NOT EXISTS student_progress_subject_uidx
  ON student_progress(profile_uid, subject_id)
  WHERE subject_id IS NOT NULL AND exam_id IS NULL AND lesson_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS student_progress_exam_uidx
  ON student_progress(profile_uid, exam_id)
  WHERE exam_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS student_progress_lesson_uidx
  ON student_progress(profile_uid, lesson_id)
  WHERE lesson_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS student_progress_goal_config_uidx
  ON student_progress(profile_uid)
  WHERE weak_topic_tag = 'DAILY_GOAL_CONFIG';
CREATE UNIQUE INDEX IF NOT EXISTS student_progress_idempotency_uidx
  ON student_progress(profile_uid, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Daily study tasks
CREATE TABLE IF NOT EXISTS daily_study_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  task_date TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'STUDY_SESSION',
  estimated_minutes INTEGER NOT NULL DEFAULT 20,
  credited_minutes INTEGER NOT NULL DEFAULT 0,
  credited_exercise_delta INTEGER NOT NULL DEFAULT 0,
  is_completed INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (estimated_minutes > 0),
  CHECK (credited_minutes >= 0 AND credited_minutes <= 60),
  CHECK (credited_exercise_delta IN (0, 1))
);

CREATE INDEX IF NOT EXISTS daily_study_tasks_user_date_idx ON daily_study_tasks(profile_uid, task_date);
CREATE UNIQUE INDEX IF NOT EXISTS daily_study_tasks_starter_uidx
  ON daily_study_tasks(profile_uid, task_date, sort_order)
  WHERE sort_order < 10;

-- Daily goal schedules
CREATE TABLE IF NOT EXISTS daily_goal_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  effective_from_date_utc TEXT NOT NULL,
  goal_type TEXT NOT NULL DEFAULT 'TIME',
  target_minutes INTEGER NOT NULL DEFAULT 90,
  target_exercises INTEGER NOT NULL DEFAULT 5,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (profile_uid, effective_from_date_utc),
  CHECK (goal_type IN ('TIME', 'EXERCISES')),
  CHECK (target_minutes >= 15 AND target_minutes <= 480),
  CHECK (target_exercises >= 1 AND target_exercises <= 50)
);

CREATE INDEX IF NOT EXISTS daily_goal_schedules_user_idx ON daily_goal_schedules(profile_uid);

-- Daily goal milestones
CREATE TABLE IF NOT EXISTS daily_goal_milestones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  milestone_date_utc TEXT NOT NULL,
  goal_type TEXT NOT NULL DEFAULT 'TIME',
  target_value INTEGER NOT NULL,
  achieved_value INTEGER NOT NULL,
  streak_after INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (profile_uid, milestone_date_utc),
  CHECK (target_value > 0 AND achieved_value >= 0 AND streak_after >= 1)
);

-- Learning activity events
CREATE TABLE IF NOT EXISTS learning_activity_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  occurred_at TEXT NOT NULL DEFAULT (datetime('now')),
  activity_date_utc TEXT NOT NULL,
  UNIQUE (profile_uid, idempotency_key),
  CHECK (activity_type IN ('EXERCISE_ATTEMPT', 'MOCK_EXAM', 'LESSON_STUDY', 'EXAM_REVIEW', 'STUDY_SESSION', 'MANUAL_EXERCISE', 'DAILY_TASK')),
  CHECK (duration_minutes >= 0 AND duration_minutes <= 360),
  CHECK (exercise_count_delta >= 0 AND exercise_count_delta <= 1)
);

CREATE INDEX IF NOT EXISTS learning_activity_events_user_date_idx ON learning_activity_events(profile_uid, activity_date_utc);
CREATE INDEX IF NOT EXISTS learning_activity_events_user_occurred_idx ON learning_activity_events(profile_uid, occurred_at);
CREATE INDEX IF NOT EXISTS learning_activity_events_source_idx ON learning_activity_events(profile_uid, source_table, source_id);

-- Favorites
CREATE TABLE IF NOT EXISTS favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  item_type TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (profile_uid, item_type, item_id)
);

CREATE INDEX IF NOT EXISTS favorites_profile_idx ON favorites(profile_uid);
