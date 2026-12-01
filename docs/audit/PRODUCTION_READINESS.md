# FAHAMNI — Production Readiness & Operations Checklist

**Date:** 2026-12-01  
**Repository:** `faroub/Fahamni-`  
**Deployment Topology Requirement:** Single-replica (`DEPLOYMENT_REPLICAS=1` + persistent local disk) OR Multi-replica (`DEPLOYMENT_REPLICAS>1` + explicit shared POSIX mount via `DOCUMENT_STORAGE_MODE=shared_posix` and `DOCUMENT_STORAGE_ROOT`)

---

## 1. Environment & Configuration Contract (Verified Against `src/lib/envConfig.ts` & `src/services/paymentGateway.ts`)

Every variable below is validated fail-closed at startup by `validateStartupEnvironment()` before Express binds its listening socket.

### 1.1 PostgreSQL Database & Migrations
- **Required Variables:** `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_SSL` (`require` or `true` for TCP in production; Unix sockets like Cloud SQL Auth Proxy `/cloudsql/...` encrypt at the proxy layer).
- **Optional Pool Tuning:** `SQL_POOL_MAX` (`2..100`, default `15`), `SQL_POOL_CONNECTION_TIMEOUT_MS` (`1000..60000`, default `10000`), `SQL_POOL_IDLE_TIMEOUT_MS` (`1000..300000`, default `30000`), `SQL_STATEMENT_TIMEOUT_MS` (`1000..300000`, default `30000`).
- **Release Migration Step:** Execute `npm run db:migrate` (`scripts/migrate.ts`) during deployment prior to shifting traffic to new revisions. The runner acquires `pg_advisory_lock(74839201)`, validates immutable SHA-256 checksums for `0004` through `0010` in `schema_migrations`, and executes pending migrations transactionally.

### 1.2 Document Storage & Replica Topology (Explicit Enforcement)
- **Actual Storage Implementation:** Confined POSIX filesystem storage (`src/db/documents.ts`) paired with PostgreSQL metadata + SHA-256 checksums (`documents` table). Object storage (S3/GCS API) is **not** currently implemented.
- **Required Topology Variables:**
  - `DOCUMENT_STORAGE_MODE`: `single_replica_local` (default) or `shared_posix`.
  - `DEPLOYMENT_REPLICAS`: integer `1..100` (default `1`).
  - `DOCUMENT_STORAGE_ROOT`: confined storage directory (defaults to `./storage/documents`).
- **Fail-Closed Startup Enforcement:**
  - In production, `DEPLOYMENT_REPLICAS > 1` with `DOCUMENT_STORAGE_MODE=single_replica_local` **refuses to start**.
  - `DOCUMENT_STORAGE_MODE=shared_posix` without an explicit `DOCUMENT_STORAGE_ROOT` **refuses to start**.
  - At boot, `verifyDocumentStorageWritable()` verifies that `DOCUMENT_STORAGE_ROOT` is an accessible writable directory supporting exclusive atomic file creation and unlink.
- **Persistence & Survival Across Restarts:**
  - Single-replica production deployments must mount a persistent disk/volume at `DOCUMENT_STORAGE_ROOT` (ephemeral container filesystems will lose uploaded exam PDFs on restart).
  - Multi-replica production deployments must mount a shared POSIX volume (e.g., Cloud Filestore, NFSv4, AWS EFS) at `DOCUMENT_STORAGE_ROOT` and set `DOCUMENT_STORAGE_MODE=shared_posix`.
- **Integrity & Concurrency Guarantees:**
  - Server-generated UUID storage keys (`<uuid>.pdf`), `realpath` confinement, symlink rejection (`lstat` + `O_NOFOLLOW`), strict PDF structure & active-content rejection, atomic staging (`<uuid>.pdf.tmp` -> `fsync` -> `rename`), full streaming SHA-256 verification before serving via `getDocumentStreamForUser()`, and in-flight upload tracking + point-in-time DB re-checks in `reconcileOrphanedDocumentFiles()`.

### 1.3 Authentication & One-Time Admin Bootstrap
- **Firebase Admin SDK:** Configure `firebase-applet-config.json` / Application Default Credentials (workload identity or `GOOGLE_APPLICATION_CREDENTIALS`). All tokens are verified with `checkRevoked = true`, `email_verified === true`, and PostgreSQL `profiles.tokens_revoked_at` checks.
- **First Administrator Bootstrap (Optional, One-Time):**
  - `ADMIN_BOOTSTRAP_EMAIL` (exact verified administrator email)
  - `ADMIN_BOOTSTRAP_TOKEN` (`>= 24` high-entropy characters; placeholders rejected)
  - Invoke `POST /api/admin/bootstrap` once on an empty admin table, then immediately unset both variables.

### 1.4 Payment Gateway (Strict Fail-Closed Validation)
- **External Checkout + Webhook (`CHARGILY_PAY`):**
  - If **any** of `CHARGILY_API_KEY`, `CHARGILY_WEBHOOK_SECRET`, or `CHARGILY_MODE` is present, **all three** are mandatory.
  - `CHARGILY_MODE` must be **exact** `'live'` or `'test'` (case-sensitive; never silently defaults to `'live'`).
  - `CHARGILY_MODE=test` rejects `live_*` keys, restricts outbound requests strictly to `https://pay.chargily.net/test/api/v2/checkouts`, and rejects non-test checkout URLs.
  - `CHARGILY_MODE=live` rejects `test_*` keys, requires `https://` `APP_URL`, and requires all production credentials.
  - Configuration is re-validated at execution time inside `createExternalCheckoutSession()` so runtime environment drift fails closed with zero outbound payment requests.
- **Webhook-Only Settlement (`PAYMENT_WEBHOOK_SECRET`):**
  - Configuring `PAYMENT_WEBHOOK_SECRET` alone enables signed webhook verification (`POST /api/payments/webhook`) with `checkoutConfigured: false` and never enables external checkout.
- **Settlement Invariant:** Checkout redirects (`?payment=pending`) never activate subscriptions or credit wallets; all settlements require cryptographically verified webhooks (`settleVerifiedPaymentEvent()`).

### 1.5 AI Execution & Security Controls
- **Required Variable:** `GEMINI_API_KEY` (server-side only; never `VITE_*`; verified absent from client bundles by `npm run verify:secrets`).
- **Model:** `gemini-4-hydrogen` (`src/routes/aiRouteHelpers.ts`, `src/services/aiQuotaService.ts`, `src/services/studyCompanionService.ts`).
- **Limits:** `AI_RATE_LIMIT_USER_PER_MIN` (default `12`), `AI_RATE_LIMIT_IP_PER_MIN` (default `30`), `GEMINI_MAX_CONCURRENCY` (default `20`), `GEMINI_MAX_USER_CONCURRENCY` (default `2`), `GEMINI_TIMEOUT_MS` (default `45000`).

### 1.6 HTTP Security, CORS & Reverse Proxy
- `NODE_ENV=production`
- `APP_URL=https://<production-domain>`
- `CORS_ALLOWED_ORIGINS` (optional comma-separated allowlist; `*` forbidden in production)
- `TRUST_PROXY_HOPS=1` (exact hop count behind Cloud Run / ALB / Nginx)
- `CSP_FRAME_ANCESTORS` (optional override; defaults to `'none'` in production)

---

## 2. Distributed Scheduler Cancellation & Idempotency Matrix

All 5 background jobs in `server.ts` run under `runWithDistributedSchedulerLock()` (`src/services/schedulerService.ts`) with explicit lease states (`OWNED` -> `OWNERSHIP_UNCERTAIN` -> `LOST` | `COMPLETED`), heartbeat failure handling, local expiry watchdog, and `AbortSignal` cancellation propagation:

| Job Name | Cadence | Lease TTL | Timeout | Cancellation & Ownership Strategy | Idempotency Guarantee |
| :--- | :---: | :---: | :---: | :--- | :--- |
| `peak_study_reminder_sweep` | 15m | 90s | 60s | Checks `signal.aborted` & `verifyOwnershipOrThrow()` before every per-student notification commit | Unique partial/daily dedupe per `(profileUid, dateKey)` in `notifications` |
| `ai_quota_reservation_reclaim` | 10m | 60s | 30s | Checks `signal.aborted` & `verifyOwnershipOrThrow()` prior to conditional reclaim SQL | Conditional `WHERE status = 'RESERVED' AND expires_at < now()` |
| `rate_limit_bucket_cleanup` | 15m | 60s | 30s | Checks `signal.aborted` & `verifyOwnershipOrThrow()` prior to expired bucket delete | Deletes only expired window rows (`window_ends_at < cutoff`) |
| `stale_pending_payment_expiry` | 30m | 90s | 45s | Checks `signal.aborted` & `verifyOwnershipOrThrow()` before each pending payment transaction | Row-level `FOR UPDATE` + status guard `status = 'PENDING'` |
| `document_orphan_reconciliation` | 6h | 120s | 90s | Checks `signal.aborted` & `verifyOwnershipOrThrow()` before every disk `unlink` | Skips `inFlightStorageKeys`, applies 10-minute grace window, and performs point-in-time DB re-check before unlink |

---

## 3. CI vs. External CD & Post-Deployment Verification

`.github/workflows/ci.yml` executes **only** pre-deployment verification and CI release authorization:
1. **Static Analysis:** `npm run lint` (`tsc --noEmit`)
2. **Build Verification:** `npm run build` (`vite build`)
3. **Security Checks:** `npm run verify:secrets`, `npm run audit:deps`, `bun install --frozen-lockfile`, SHA-pinned actions
4. **Automated QA:** `npm run db:migrate` (ephemeral PostgreSQL 16) + `npm run test:coverage`
5. **CI Release Authorization (`ci-release-authorization`):** Verifies all upstream gates passed on `main`. It does **not** deploy containers or mutate production databases.

**External Deployment & Post-Deployment Verification Runbook (CD System):**
1. Build and push immutable container image from the CI-authorized commit SHA.
2. Execute `npm run db:migrate` against the production PostgreSQL instance.
3. Deploy revision respecting storage topology (`DEPLOYMENT_REPLICAS=1` with persistent local volume, OR `DOCUMENT_STORAGE_MODE=shared_posix` with shared POSIX mount).
4. Configure liveness probe on `GET /api/health` (expects HTTP `200`, `{"status":"ok"}`).
5. Configure readiness probe on `GET /api/ready` (expects HTTP `200`, `{"status":"ready","checks":{"database":"ok"}}`; returns HTTP `503` during DB outage or graceful shutdown drain).
6. Smoke-test post-deployment endpoints: confirm `GET /api/health`, `GET /api/ready`, `GET /api/documents/99999999` (`401`), and `GET /api/admin/documents` (`401`).

---

## 4. Backup, Restore, Crash Recovery & Rollback

### 4.1 Backup & Restore
- **PostgreSQL:** Enable automated daily managed backups + continuous WAL Point-in-Time Recovery (PITR) with encrypted off-host snapshots.
- **Document Storage (`DOCUMENT_STORAGE_ROOT`):** Schedule synchronized volume snapshots matching PostgreSQL backup windows. After any restore, run `POST /api/admin/documents/reconcile` (with header `X-Admin-Confirm: ADMIN_RECONCILE_DOCUMENTS`) to identify any missing disk files (`missingDiskFiles`) or orphaned files.

### 4.2 Crash Recovery & Graceful Shutdown
- On `SIGTERM`/`SIGINT`, `server.ts` immediately flips `isShuttingDown = true` (`GET /api/ready` returns `503`), stops accepting new connections, aborts active scheduler jobs (`abortAllActiveSchedulerJobs()`), awaits pending AI quota finalizations (`awaitPendingAiQuotaFinalizations()`), closes SSE streams, drains in-flight HTTP requests, and closes the PostgreSQL pool.
- On abrupt `SIGKILL`/OOM crash:
  - Uncommitted PostgreSQL transactions roll back automatically.
  - Stale `scheduler_job_leases` expire after their TTL (`60s–120s`) so healthy replicas resume safely.
  - Stale `RESERVED` AI quota reservations expire and are reclaimed by `ai_quota_reservation_reclaim`.
  - Orphaned `.pdf.tmp` staging files left on disk are cleaned by `document_orphan_reconciliation` after the 10-minute grace window.

### 4.3 Rollback Procedure
- **Application Rollback:** Shift traffic back to the previous immutable container revision. All REST endpoints and response schemas preserve backward compatibility.
- **Database Rollback:** Migrations `0004`–`0010` are strictly additive and non-destructive; previous application revisions remain compatible without dropping tables or columns.
