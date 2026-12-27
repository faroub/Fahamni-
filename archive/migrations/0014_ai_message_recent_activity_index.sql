-- Migration 0014: Composite index to efficiently fetch recent AI-generated
-- assistant messages per user for activity estimation.
-- Supports the WHERE role='assistant' AND is_ai_generated=true ORDER BY
-- created_at DESC access pattern in loadEstimatedAiActivityForUser.
CREATE INDEX IF NOT EXISTS "ai_messages_role_ai_generated_created_idx"
  ON "ai_messages" ("role", "is_ai_generated", "created_at" DESC);
