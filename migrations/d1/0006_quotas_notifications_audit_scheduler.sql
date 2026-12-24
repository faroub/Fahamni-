-- Migration 0006: AI quota, rate limiting, notifications, audit, scheduler, telemetry
-- SQLite / D1 compatible

-- AI daily quota buckets
CREATE TABLE IF NOT EXISTS ai_daily_quota_buckets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  quota_date_utc TEXT NOT NULL,
  consumed_units INTEGER NOT NULL DEFAULT 0,
  reserved_units INTEGER NOT NULL DEFAULT 0,
  effective_limit INTEGER NOT NULL DEFAULT 15,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (profile_uid, quota_date_utc),
  CHECK (consumed_units >= 0),
  CHECK (reserved_units >= 0),
  CHECK (effective_limit > 0)
);

-- AI usage ledger
CREATE TABLE IF NOT EXISTS ai_usage_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reservation_token TEXT NOT NULL UNIQUE,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  quota_date_utc TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  idempotency_key TEXT,
  units INTEGER NOT NULL DEFAULT 1,
  plan_tier TEXT NOT NULL DEFAULT 'FREE',
  daily_limit_snapshot INTEGER NOT NULL DEFAULT 15,
  admin_exception_applied INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'RESERVED',
  failure_reason TEXT,
  token_estimate INTEGER NOT NULL DEFAULT 0,
  model_name TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
  expires_at TEXT NOT NULL,
  finalized_at TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (units > 0),
  CHECK (daily_limit_snapshot > 0),
  CHECK (status IN ('RESERVED', 'CONSUMED', 'RELEASED', 'EXPIRED'))
);

CREATE INDEX IF NOT EXISTS ai_usage_ledger_user_date_idx ON ai_usage_ledger(profile_uid, quota_date_utc);
CREATE INDEX IF NOT EXISTS ai_usage_ledger_status_expires_idx ON ai_usage_ledger(status, expires_at);

-- AI quota overrides
CREATE TABLE IF NOT EXISTS ai_quota_overrides (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL UNIQUE REFERENCES profiles(uid) ON DELETE CASCADE,
  override_daily_limit INTEGER,
  is_unlimited INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  granted_by_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (override_daily_limit IS NULL OR override_daily_limit > 0)
);

-- API rate limit buckets
CREATE TABLE IF NOT EXISTS api_rate_limit_buckets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket_key TEXT NOT NULL,
  window_start TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  hit_count INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (bucket_key, window_start),
  CHECK (hit_count >= 1)
);

CREATE INDEX IF NOT EXISTS api_rate_limit_expires_idx ON api_rate_limit_buckets(expires_at);

-- Notifications
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_uid TEXT NOT NULL REFERENCES profiles(uid) ON DELETE CASCADE,
  category TEXT NOT NULL DEFAULT 'SYSTEM',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  link_page TEXT NOT NULL DEFAULT 'dashboard',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS notifications_profile_idx ON notifications(profile_uid);
CREATE INDEX IF NOT EXISTS notifications_unread_idx ON notifications(profile_uid, is_read);

-- Telemetry performance records
CREATE TABLE IF NOT EXISTS telemetry_performance_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metric_name TEXT NOT NULL,
  metric_value REAL NOT NULL,
  rating TEXT NOT NULL,
  route_id TEXT,
  client_timestamp TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (metric_name IN ('LCP', 'FCP', 'CLS', 'FID', 'INP', 'TTFB', 'RouteLoad', 'PdfRender')),
  CHECK (rating IN ('good', 'needs-improvement', 'poor')),
  CHECK (metric_value >= 0)
);

CREATE INDEX IF NOT EXISTS telemetry_metric_name_idx ON telemetry_performance_records(metric_name);
CREATE INDEX IF NOT EXISTS telemetry_route_id_idx ON telemetry_performance_records(route_id);
CREATE INDEX IF NOT EXISTS telemetry_created_at_idx ON telemetry_performance_records(created_at);

-- Audit logs
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_uid TEXT REFERENCES profiles(uid) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS audit_logs_actor_idx ON audit_logs(actor_uid);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON audit_logs(created_at);

-- Scheduler leases (distributed lock replacement for pg_advisory_xact_lock)
CREATE TABLE IF NOT EXISTS scheduler_leases (
  job_name TEXT PRIMARY KEY,
  locked_by TEXT NOT NULL,
  lease_expires_at TEXT NOT NULL,
  last_started_at TEXT,
  last_completed_at TEXT,
  last_status TEXT NOT NULL DEFAULT 'IDLE',
  last_error TEXT,
  run_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (last_status IN ('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED'))
);

CREATE INDEX IF NOT EXISTS scheduler_leases_expires_idx ON scheduler_leases(lease_expires_at);

-- Schema migrations tracking
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  checksum_sha256 TEXT NOT NULL,
  execution_ms INTEGER NOT NULL DEFAULT 0,
  applied_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (execution_ms >= 0)
);

CREATE INDEX IF NOT EXISTS schema_migrations_applied_at_idx ON schema_migrations(applied_at);

CREATE UNIQUE INDEX IF NOT EXISTS ai_usage_ledger_idempotency_uidx ON ai_usage_ledger(profile_uid, endpoint, idempotency_key) WHERE idempotency_key IS NOT NULL;
