-- TASK 07: AI Conversation Persistence & Performance Indexes
-- Optimizes cursor-paginated conversation listings, saved/subject filters,
-- paginated reverse-chronological message fetches, and progress analytics queries.

CREATE INDEX IF NOT EXISTS "ai_conversations_profile_updated_id_idx"
  ON "ai_conversations" ("profile_uid", "updated_at" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "ai_conversations_profile_saved_idx"
  ON "ai_conversations" ("profile_uid", "updated_at" DESC, "id" DESC)
  WHERE "is_saved" = true;

CREATE INDEX IF NOT EXISTS "ai_conversations_profile_subject_idx"
  ON "ai_conversations" ("profile_uid", "subject_name", "updated_at" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "ai_messages_conv_id_desc_idx"
  ON "ai_messages" ("conversation_id", "id" DESC);

CREATE INDEX IF NOT EXISTS "ai_messages_conv_role_created_idx"
  ON "ai_messages" ("conversation_id", "role", "created_at");
