-- Migration 0001: Base schema - identity, student profiles, academic taxonomy
-- SQLite / D1 compatible

-- Profiles (identity & governance)
CREATE TABLE IF NOT EXISTS profiles (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  arabic_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'STUDENT',
  preferred_lang TEXT NOT NULL DEFAULT 'ar',
  is_active INTEGER NOT NULL DEFAULT 1,
  tokens_revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (role IN ('STUDENT', 'ADMIN'))
);

CREATE INDEX IF NOT EXISTS profiles_role_idx ON profiles(role);
CREATE UNIQUE INDEX IF NOT EXISTS profiles_email_lower_uidx ON profiles(lower(email));

-- Student profiles (academic info + wallet credits)
CREATE TABLE IF NOT EXISTS student_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL UNIQUE REFERENCES profiles(uid) ON DELETE CASCADE,
  education_level TEXT NOT NULL DEFAULT 'BAC',
  academic_year TEXT NOT NULL DEFAULT '3AS',
  branch TEXT NOT NULL DEFAULT 'Sciences Expérimentales',
  wilaya TEXT NOT NULL DEFAULT '16 — Alger Centre',
  lycee TEXT NOT NULL DEFAULT 'Lycée Frantz Fanon',
  exam_center TEXT NOT NULL DEFAULT 'Centre ONEC Alger-Est',
  matricule TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  daily_goal_minutes INTEGER NOT NULL DEFAULT 90,
  study_streak_days INTEGER NOT NULL DEFAULT 0,
  target_grade REAL NOT NULL DEFAULT 16.5,
  preferred_dialect TEXT NOT NULL DEFAULT 'mixte',
  pedagogic_style TEXT NOT NULL DEFAULT 'rigorous',
  auto_ocr_bareme INTEGER NOT NULL DEFAULT 1,
  dark_formula_mode INTEGER NOT NULL DEFAULT 0,
  notifications_json TEXT NOT NULL DEFAULT '{"onecDates":true,"weeklyAnalytics":true,"ebbinghausReminders":true,"wilayaRankings":false}',
  credits_dzd INTEGER NOT NULL DEFAULT 1250,
  plan_tier TEXT NOT NULL DEFAULT 'FREE',
  onboarding_completed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (credits_dzd >= 0),
  CHECK (study_streak_days >= 0),
  CHECK (daily_goal_minutes > 0),
  CHECK (plan_tier IN ('FREE', 'STUDENT_PRO', 'PREMIUM'))
);

CREATE INDEX IF NOT EXISTS student_profiles_level_idx ON student_profiles(education_level);
CREATE INDEX IF NOT EXISTS student_profiles_wilaya_idx ON student_profiles(wilaya);

-- Education levels
CREATE TABLE IF NOT EXISTS education_levels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  arabic_name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- Academic years
CREATE TABLE IF NOT EXISTS academic_years (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level_id INTEGER NOT NULL REFERENCES education_levels(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (level_id, code)
);

-- Branches
CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level_id INTEGER NOT NULL REFERENCES education_levels(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  arabic_name TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS branches_level_idx ON branches(level_id);

-- Subjects
CREATE TABLE IF NOT EXISTS subjects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  arabic_name TEXT NOT NULL,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  coefficient INTEGER NOT NULL DEFAULT 3,
  color_token TEXT NOT NULL DEFAULT 'primary'
);

CREATE INDEX IF NOT EXISTS subjects_branch_idx ON subjects(branch_id);

-- Universities
CREATE TABLE IF NOT EXISTS universities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  arabic_name TEXT NOT NULL,
  wilaya TEXT NOT NULL,
  city TEXT NOT NULL
);

-- Faculties
CREATE TABLE IF NOT EXISTS faculties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  university_id INTEGER NOT NULL REFERENCES universities(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  arabic_name TEXT NOT NULL,
  UNIQUE (university_id, code)
);

-- Departments
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  faculty_id INTEGER NOT NULL REFERENCES faculties(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  arabic_name TEXT NOT NULL,
  UNIQUE (faculty_id, code)
);
