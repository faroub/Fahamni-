-- Migration 0004: AI tutor persistence (conversations, messages)
-- SQLite / D1 compatible

CREATE TABLE IF NOT EXISTS ai_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  title TEXT NOT NULL,
  subject_name TEXT NOT NULL DEFAULT 'Mathématiques',
  dialect TEXT NOT NULL DEFAULT 'ar',
  tone TEXT NOT NULL DEFAULT 'socratic',
  is_saved INTEGER NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  last_message_preview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (message_count >= 0)
);

CREATE INDEX IF NOT EXISTS ai_conversations_profile_idx ON ai_conversations(profile_uid);
CREATE INDEX IF NOT EXISTS ai_conversations_updated_idx ON ai_conversations(updated_at);
CREATE INDEX IF NOT EXISTS ai_conversations_profile_updated_id_idx
  ON ai_conversations(profile_uid, updated_at, id);
CREATE INDEX IF NOT EXISTS ai_conversations_profile_saved_idx
  ON ai_conversations(profile_uid, updated_at, id)
  WHERE is_saved = 1;
CREATE INDEX IF NOT EXISTS ai_conversations_profile_subject_idx
  ON ai_conversations(profile_uid, subject_name, updated_at, id);

CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  structured_json TEXT,
  attachment_name TEXT,
  attachment_mime_type TEXT,
  is_ai_generated INTEGER NOT NULL DEFAULT 0,
  feedback_rating INTEGER,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (role IN ('user', 'assistant')),
  CHECK (feedback_rating IS NULL OR feedback_rating IN (-1, 1))
);

CREATE INDEX IF NOT EXISTS ai_messages_conv_idx ON ai_messages(conversation_id);
CREATE INDEX IF NOT EXISTS ai_messages_conv_id_desc_idx ON ai_messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS ai_messages_conv_role_created_idx
  ON ai_messages(conversation_id, role, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS ai_messages_conv_role_idempotency_uidx
  ON ai_messages(conversation_id, role, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
