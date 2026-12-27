-- ============================================================================
-- Migration 0005: Identity, Authentication & RBAC Hardening
-- ============================================================================
-- Safe to run multiple times (idempotent).
--
-- Pre-migration check / backfill:
--   1. Normalize stored profile emails to trimmed lowercase so case-insensitive
--      identity mapping is consistent.
--   2. Add `tokens_revoked_at` to `profiles` for immediate server-side token
--      invalidation upon deactivation, demotion, or administrative revocation.
--   3. Enforce case-insensitive email uniqueness via `profiles_email_lower_uidx`
--      so mixed-case duplicates cannot collide or hijack accounts.
--   4. Creates `api_rate_limit_buckets` for rate limiting.
-- ============================================================================

UPDATE profiles
SET email = lower(btrim(email))
WHERE email <> lower(btrim(email));

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS tokens_revoked_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_email_lower_uidx
  ON profiles (lower(email));

CREATE TABLE IF NOT EXISTS api_rate_limit_buckets (
  id serial PRIMARY KEY,
  bucket_key text NOT NULL,
  window_start timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  hit_count integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE api_rate_limit_buckets
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS api_rate_limit_bucket_window_uidx
  ON api_rate_limit_buckets (bucket_key, window_start);

CREATE INDEX IF NOT EXISTS api_rate_limit_expires_idx
  ON api_rate_limit_buckets (expires_at);
