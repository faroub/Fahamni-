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
-- ============================================================================

UPDATE profiles
SET email = lower(btrim(email))
WHERE email <> lower(btrim(email));

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS tokens_revoked_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS profiles_email_lower_uidx
  ON profiles (lower(email));
