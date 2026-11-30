-- ============================================================================
-- FAHAMNI — Migration 0010: Schema Migrations Ledger & Domain CHECK Constraints
-- ============================================================================
-- Tracks applied SQL migrations with SHA-256 integrity checksums and enforces
-- strict domain CHECK constraints on enum-like status, tier, visibility,
-- currency, billing cycle, and ledger columns across core tables.
-- All statements are idempotent and safe to re-run on existing environments.
-- ============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  filename text NOT NULL UNIQUE,
  checksum_sha256 text NOT NULL,
  execution_ms integer NOT NULL DEFAULT 0,
  applied_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT schema_migrations_execution_ms_non_negative CHECK (execution_ms >= 0)
);

CREATE INDEX IF NOT EXISTS schema_migrations_applied_at_idx
  ON schema_migrations (applied_at DESC);

-- 1. student_profiles.plan_tier domain constraint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'student_profiles_valid_plan_tier'
  ) THEN
    ALTER TABLE student_profiles
      ADD CONSTRAINT student_profiles_valid_plan_tier
      CHECK (plan_tier IN ('FREE', 'STUDENT_PRO', 'PREMIUM'));
  END IF;
END $$;

-- 2. documents.visibility domain constraint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'documents_valid_visibility'
  ) THEN
    ALTER TABLE documents
      ADD CONSTRAINT documents_valid_visibility
      CHECK (visibility IN ('PUBLIC', 'AUTHENTICATED', 'PRIVATE'));
  END IF;
END $$;

-- 3. exams.publication_status & exams.verification_status domain constraints
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'exams_valid_publication_status'
  ) THEN
    ALTER TABLE exams
      ADD CONSTRAINT exams_valid_publication_status
      CHECK (publication_status IN ('PUBLISHED', 'DRAFT', 'ARCHIVED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'exams_valid_verification_status'
  ) THEN
    ALTER TABLE exams
      ADD CONSTRAINT exams_valid_verification_status
      CHECK (verification_status IN ('VERIFIED', 'PENDING', 'AI_ASSISTED'));
  END IF;
END $$;

-- 4. subscriptions.plan_tier & subscriptions.billing_cycle domain constraints
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'subscriptions_valid_plan_tier'
  ) THEN
    ALTER TABLE subscriptions
      ADD CONSTRAINT subscriptions_valid_plan_tier
      CHECK (plan_tier IN ('FREE', 'STUDENT_PRO', 'PREMIUM'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'subscriptions_valid_billing_cycle'
  ) THEN
    ALTER TABLE subscriptions
      ADD CONSTRAINT subscriptions_valid_billing_cycle
      CHECK (billing_cycle IN ('MONTHLY', 'YEARLY'));
  END IF;
END $$;

-- 5. payments.currency domain constraint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_valid_currency'
  ) THEN
    ALTER TABLE payments
      ADD CONSTRAINT payments_valid_currency
      CHECK (currency = 'DZD');
  END IF;
END $$;

-- 6. wallet_ledger_entries.entry_type domain constraint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'wallet_ledger_entries_valid_entry_type'
  ) THEN
    ALTER TABLE wallet_ledger_entries
      ADD CONSTRAINT wallet_ledger_entries_valid_entry_type
      CHECK (
        entry_type IN (
          'TOPUP_CREDIT',
          'SUBSCRIPTION_DEBIT',
          'REFUND_CREDIT',
          'ADJUSTMENT',
          'ADMIN_ADJUSTMENT'
        )
      );
  END IF;
END $$;

-- 7. scheduler_leases.last_status domain constraint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'scheduler_leases_valid_status'
  ) THEN
    ALTER TABLE scheduler_leases
      ADD CONSTRAINT scheduler_leases_valid_status
      CHECK (last_status IN ('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED'));
  END IF;
END $$;
