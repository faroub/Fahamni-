-- Migration 0005: Subscriptions, payments, wallet ledger, webhook events
-- SQLite / D1 compatible

CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  plan_tier TEXT NOT NULL DEFAULT 'FREE',
  billing_cycle TEXT NOT NULL DEFAULT 'MONTHLY',
  price_dzd INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
  ai_daily_limit INTEGER NOT NULL DEFAULT 15,
  current_period_start TEXT NOT NULL DEFAULT (datetime('now')),
  current_period_end TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (price_dzd >= 0),
  CHECK (status IN ('PENDING_PAYMENT', 'ACTIVE', 'CANCELLED', 'EXPIRED', 'FAILED')),
  CHECK (plan_tier IN ('FREE', 'STUDENT_PRO', 'PREMIUM')),
  CHECK (billing_cycle IN ('MONTHLY', 'YEARLY'))
);

CREATE INDEX IF NOT EXISTS subscriptions_profile_idx ON subscriptions(profile_uid);
CREATE INDEX IF NOT EXISTS subscriptions_profile_status_idx ON subscriptions(profile_uid, status);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
  payment_purpose TEXT NOT NULL DEFAULT 'SUBSCRIPTION',
  intended_plan_tier TEXT,
  intended_billing_cycle TEXT,
  amount_dzd INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'DZD',
  provider TEXT NOT NULL DEFAULT 'EDAHABIA',
  external_provider TEXT NOT NULL DEFAULT 'UNCONFIGURED_GATEWAY',
  reference_code TEXT NOT NULL UNIQUE,
  idempotency_key TEXT,
  provider_checkout_id TEXT,
  provider_transaction_id TEXT,
  checkout_url TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  failure_reason TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  settled_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (amount_dzd > 0),
  CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED', 'CANCELLED')),
  CHECK (payment_purpose IN ('SUBSCRIPTION', 'WALLET_TOPUP')),
  CHECK (currency = 'DZD')
);

CREATE INDEX IF NOT EXISTS payments_profile_idx ON payments(profile_uid);
CREATE INDEX IF NOT EXISTS payments_status_idx ON payments(status);

CREATE UNIQUE INDEX IF NOT EXISTS subscriptions_one_active_per_user_uidx ON subscriptions(profile_uid) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX IF NOT EXISTS payments_profile_idempotency_uidx ON payments(profile_uid, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_checkout_uidx ON payments(provider_checkout_id) WHERE provider_checkout_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_transaction_uidx ON payments(provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS wallet_ledger_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  payment_id INTEGER REFERENCES payments(id) ON DELETE RESTRICT,
  entry_type TEXT NOT NULL,
  delta_dzd INTEGER NOT NULL,
  balance_before_dzd INTEGER NOT NULL,
  balance_after_dzd INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'DZD',
  reference_code TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (balance_after_dzd >= 0),
  CHECK (balance_before_dzd >= 0),
  CHECK (delta_dzd <> 0),
  CHECK (balance_before_dzd + delta_dzd = balance_after_dzd),
  CHECK (entry_type IN ('TOPUP_CREDIT', 'SUBSCRIPTION_DEBIT', 'REFUND_CREDIT', 'ADJUSTMENT', 'ADMIN_ADJUSTMENT'))
);

CREATE INDEX IF NOT EXISTS wallet_ledger_profile_idx ON wallet_ledger_entries(profile_uid);
CREATE INDEX IF NOT EXISTS wallet_ledger_payment_idx ON wallet_ledger_entries(payment_id);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
  reference_code TEXT,
  signature_hash TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  processing_status TEXT NOT NULL DEFAULT 'RECEIVED',
  error_message TEXT,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  processed_at TEXT,
  UNIQUE (provider, event_id)
);

CREATE INDEX IF NOT EXISTS payment_webhook_payment_idx ON payment_webhook_events(payment_id);
