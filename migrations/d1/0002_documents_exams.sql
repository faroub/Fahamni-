-- Migration 0002: Documents, exams, exam solutions
-- SQLite / D1 compatible

-- Documents (PDF metadata; binaries live in R2, not in D1)
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  storage_key TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256_checksum TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  r2_url TEXT NOT NULL,
  uploaded_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  visibility TEXT NOT NULL DEFAULT 'AUTHENTICATED',
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (size_bytes > 0),
  CHECK (visibility IN ('PUBLIC', 'AUTHENTICATED', 'PRIVATE'))
);

CREATE INDEX IF NOT EXISTS documents_uploader_idx ON documents(uploaded_by_uid);
CREATE UNIQUE INDEX IF NOT EXISTS documents_uploader_idempotency_uidx
  ON documents(uploaded_by_uid, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Exams
CREATE TABLE IF NOT EXISTS exams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  arabic_title TEXT NOT NULL DEFAULT '',
  program TEXT NOT NULL,
  year INTEGER NOT NULL,
  session_label TEXT NOT NULL DEFAULT 'Session Normale',
  level_id INTEGER REFERENCES education_levels(id) ON DELETE SET NULL,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  university_id INTEGER REFERENCES universities(id) ON DELETE SET NULL,
  faculty_id INTEGER REFERENCES faculties(id) ON DELETE SET NULL,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  specialty TEXT NOT NULL DEFAULT '',
  semester TEXT NOT NULL DEFAULT '',
  coeff INTEGER NOT NULL DEFAULT 5,
  duration_minutes INTEGER NOT NULL DEFAULT 210,
  difficulty_score REAL NOT NULL DEFAULT 7.5,
  difficulty_label TEXT NOT NULL DEFAULT 'Élevée',
  topics_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'ONEC Algérie — Ministère de l’Éducation Nationale',
  verification_status TEXT NOT NULL DEFAULT 'VERIFIED',
  publication_status TEXT NOT NULL DEFAULT 'PUBLISHED',
  original_document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  view_count INTEGER NOT NULL DEFAULT 0,
  download_count INTEGER NOT NULL DEFAULT 0,
  content_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (publication_status IN ('PUBLISHED', 'DRAFT', 'ARCHIVED')),
  CHECK (verification_status IN ('VERIFIED', 'PENDING', 'AI_ASSISTED', 'UNVERIFIED'))
);

CREATE INDEX IF NOT EXISTS exams_program_year_idx ON exams(program, year);
CREATE INDEX IF NOT EXISTS exams_subject_idx ON exams(subject_id);
CREATE INDEX IF NOT EXISTS exams_branch_idx ON exams(branch_id);
CREATE INDEX IF NOT EXISTS exams_university_idx ON exams(university_id);
CREATE INDEX IF NOT EXISTS exams_publication_idx ON exams(publication_status);

-- Exam solutions
CREATE TABLE IF NOT EXISTS exam_solutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  solution_type TEXT NOT NULL DEFAULT 'OFFICIAL_MINISTRY',
  is_official INTEGER NOT NULL DEFAULT 1,
  verification_status TEXT NOT NULL DEFAULT 'VERIFIED',
  summary_text TEXT NOT NULL DEFAULT '',
  structured_steps_json TEXT NOT NULL DEFAULT '[]',
  solution_document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  created_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (exam_id, is_official)
);

CREATE INDEX IF NOT EXISTS exam_solutions_exam_idx ON exam_solutions(exam_id);
