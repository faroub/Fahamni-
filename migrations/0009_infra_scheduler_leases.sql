-- Migration 0009: Distributed scheduler lease coordination for multi-replica safety
CREATE TABLE IF NOT EXISTS "scheduler_leases" (
  "job_name" text PRIMARY KEY NOT NULL,
  "locked_by" text NOT NULL,
  "lease_expires_at" timestamp with time zone NOT NULL,
  "last_started_at" timestamp with time zone,
  "last_completed_at" timestamp with time zone,
  "last_status" text DEFAULT 'IDLE' NOT NULL,
  "last_error" text,
  "run_count" integer DEFAULT 0 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "scheduler_leases_expires_idx" ON "scheduler_leases" ("lease_expires_at");
