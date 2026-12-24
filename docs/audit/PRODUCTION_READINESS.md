> **HISTORICAL RECORD — not current operational guidance.** This document describes the previous Express + PostgreSQL (Cloud SQL) + Vercel deployment and is preserved for audit traceability. The active Cloudflare target is documented in [../DEPLOYMENT.md](../DEPLOYMENT.md) and [../ARCHITECTURE.md](../ARCHITECTURE.md).

# FAHAMNI — Production Readiness & Operations Checklist

**Date:** 2026-12-03  
**Repository:** `faroub/Fahamni-`  
**Deployment Topology Requirement:** Single-replica (`DEPLOYMENT_REPLICAS=1` + persistent local disk) OR Multi-replica (`DEPLOYMENT_REPLICAS>1` + explicit shared POSIX mount via `DOCUMENT_STORAGE_MODE=shared_posix` and `DOCUMENT_STORAGE_ROOT`)

---

## 1. Environment & Configuration Contract (Verified Against `src/lib/envConfig.ts` & `src/services/paymentGateway.ts`)

Every variable below is validated fail-closed at startup by `validateStartupEnvironment()` before Express binds its listening socket.

### 1.1 PostgreSQL Database, Connection Budget & Migrations
- **Required Variables:** `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_SSL` (`require` or `true` for TCP in production; Unix sockets like Cloud SQL Auth Proxy `/cloudsql/...` encrypt at the proxy layer).
- **Pool & Listener Connection Budget:** `SQL_POOL_MAX` (`2..100`, default `15`) governs pooled query connections. Each replica also holds **1 dedicated non-pooled `pg.Client`** (`application_name: fahamni-sse-listener`) for cross-replica Study-Goal SSE `LISTEN`/`NOTIFY`. Provision PostgreSQL `max_connections >= (DEPLOYMENT_REPLICAS * (SQL_POOL_MAX + 1)) + admin_headroom`.
- **Pooler Requirement for `LISTEN`/`NOTIFY`:** If deploying PgBouncer or an external connection proxy in front of PostgreSQL, `fahamni-sse-listener` requires **direct PostgreSQL connectivity or Session Pooling mode** (PgBouncer Transaction Pooling does not support `LISTEN`/`NOTIFY`).
- **Release Migration Step:** Execute `npm run db:migrate` (`scripts/migrate.ts`) during deployment prior to shifting traffic to new revisions. The runner acquires `pg_advisory_lock(74839201)`, validates immutable SHA-256 checksums for `0004` through `0011` in `schema_migrations`, and executes pending migrations transactionally and idempotently.

### 1.2 Document Storage & Replica Topology (Explicit Enforcement)
- **Actual Storage Implementation:** Confined POSIX filesystem storage (`src/db/documents.ts`) paired with PostgreSQL metadata + SHA-256 checksums (`documents` table). Native object storage (GCS/S3) is **not** currently implemented (see Section 5 for the migration proposal).
- **Required Topology Variables:**
  - `DOCUMENT_STORAGE_MODE`: `single_replica_local` (default) or `shared_posix`.
  - `DEPLOYMENT_REPLICAS`: integer `1..100` (default `1`).
  - `DOCUMENT_STORAGE_ROOT`: confined storage directory (defaults to `./storage/documents`).
- **Fail-Closed Startup & Runtime Enforcement:**
  - In production, `DEPLOYMENT_REPLICAS > 1` with `DOCUMENT_STORAGE_MODE=single_replica_local` **refuses to start**.
  - `DOCUMENT_STORAGE_MODE=shared_posix` without an explicit `DOCUMENT_STORAGE_ROOT` **refuses to start**.
  - At boot, `verifyDocumentStorageWritable()` verifies that `DOCUMENT_STORAGE_ROOT` is an accessible writable directory supporting exclusive atomic file creation and unlink.
  - On reads and reconciliation (`assertConfinedExistingFile`, `reconcileOrphanedDocumentFiles`), missing or unmounted storage roots fail closed with HTTP `503 DOCUMENT_STORAGE_UNAVAILABLE` without leaking OS paths and without silently creating an empty container-local directory.
- **Persistence & Survival Across Restarts:**
  - Single-replica production deployments must mount a persistent disk/volume at `DOCUMENT_STORAGE_ROOT` (ephemeral container filesystems will lose uploaded exam PDFs on restart).
  - Multi-replica production deployments must mount a shared POSIX volume (e.g., Cloud Filestore, NFSv4, AWS EFS) at `DOCUMENT_STORAGE_ROOT` and set `DOCUMENT_STORAGE_MODE=shared_posix`.
- **Integrity, Atomicity & Crash-Recovery Guarantees:**
  - Server-generated UUID storage keys (`<uuid>.pdf`), `realpath` confinement, symlink rejection (`lstat` + `O_NOFOLLOW`), strict PDF structure & active-content rejection, atomic staging (`<uuid>.pdf.tmp` -> file `fsync` -> atomic `rename` -> best-effort parent directory `fsync`), full streaming SHA-256 verification before serving via `getDocumentStreamForUser()`, in-flight upload tracking, and fail-closed point-in-time DB re-checks in `reconcileOrphanedDocumentFiles()`.

### 1.3 Cross-Replica Real-Time Study-Goal SSE (`src/services/studyGoalPubSub.ts`)
- **Transport:** PostgreSQL `LISTEN`/`NOTIFY` on channel `fahamni_daily_goal_updates` via a dedicated non-pooled `pg.Client` per replica.
- **Privacy & Trust Boundary:** Notifications carry **only** an opaque delivery signal `{ v: 1, eventId, originInstanceId, recipientTag }` where `recipientTag` is a truncated SHA-256 hash of `uid`. Raw user identifiers and study data never cross the `NOTIFY` channel. Receiving replicas always fetch the authoritative snapshot from PostgreSQL (`getDailyStudyGoalSnapshot(uid)`) before pushing to locally authenticated streams.
- **Reliability:** Bounded event deduplication (`eventId` TTL cache), per-user coalesced DB reconciliation under concurrent writes, capped exponential backoff reconnection on DB listener drops, automatic full reconciliation of all connected local streams upon reconnect (recovering updates missed during listener outages), and clean `UNLISTEN` + client close + SSE stream termination on `SIGTERM`/`SIGINT`.

### 1.4 Authentication & One-Time Admin Bootstrap
- **Firebase Admin SDK:** Configure `firebase-applet-config.json` / Application Default Credentials (workload identity or `GOOGLE_APPLICATION_CREDENTIALS`). All tokens are verified with `checkRevoked = true`, `email_verified === true`, and PostgreSQL `profiles.tokens_revoked_at` checks.
- **First Administrator Bootstrap (Optional, One-Time):**
  - `ADMIN_BOOTSTRAP_EMAIL` (exact verified administrator email)
  - `ADMIN_BOOTSTRAP_TOKEN` (`>= 24` high-entropy characters; placeholders rejected)
  - Invoke `POST /api/admin/bootstrap` once on an empty admin table, then immediately unset both variables.

### 1.5 Payment Gateway (Strict Fail-Closed Validation)
- **External Checkout + Webhook (`CHARGILY_PAY`):**
  - If **any** of `CHARGILY_API_KEY`, `CHARGILY_WEBHOOK_SECRET`, or `CHARGILY_MODE` is present, **all three** are mandatory.
  - `CHARGILY_MODE` must be **exact** `'live'` or `'test'` (case-sensitive; never silently defaults to `'live'`).
  - `CHARGILY_MODE=test` rejects `live_*` keys, restricts outbound requests strictly to `https://pay.chargily.net/test/api/v2/checkouts`, and validates checkout URLs via strict `URL` parsing.
  - `CHARGILY_MODE=live` rejects `test_*` keys, requires `https://` `APP_URL`, and requires all production credentials.
  - Only explicitly mapped methods (`EDAHABIA`, `CIB`) are accepted; unsupported methods (`BARIDIMOB`, unknown) fail closed before DB inserts.
- **Provider Binding & Settlement Invariant:** Every pending payment binds `externalProvider` and `providerCheckoutId` at creation. `verifyAndParsePaymentWebhook()` rejects ambiguous dual-provider signature headers and validates timing-safe HMAC signatures against the provider's secret. `settleVerifiedPaymentEvent()` enforces exact provider & persisted identifier matching before settlement or idempotent replay handling. Checkout redirects never activate subscriptions or credit wallets.

### 1.6 AI Execution & Security Controls
- **Required Variable:** `GEMINI_API_KEY` (server-side only; never `VITE_*`; verified absent from client bundles by `npm run verify:secrets`).
- **Model:** `gemini-4-hydrogen` (`src/routes/aiRouteHelpers.ts`, `src/services/aiQuotaService.ts`, `src/services/studyCompanionService.ts`).
- **Limits:** `AI_RATE_LIMIT_USER_PER_MIN` (default `12`), `AI_RATE_LIMIT_IP_PER_MIN` (default `30`), `GEMINI_MAX_CONCURRENCY` (default `20`), `GEMINI_MAX_USER_CONCURRENCY` (default `2`), `GEMINI_TIMEOUT_MS` (default `45000`).

### 1.7 HTTP Security, CORS & Reverse Proxy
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
| `document_orphan_reconciliation` | 6h | 120s | 90s | Checks `signal.aborted` & `verifyOwnershipOrThrow()` before every disk `unlink` | Skips `inFlightStorageKeys`, applies 10-minute grace window, fails closed on DB error, and performs point-in-time DB re-check before unlink |

---

## 3. CI Release Gate vs. External CD Integration Contract

`.github/workflows/ci.yml` executes **only** pre-deployment verification and commit-bound CI release authorization (`permissions: contents: read`, zero deployment credentials, SHA-pinned actions):
1. **Static Analysis:** `npm run lint` (`tsc --noEmit`)
2. **Build Verification:** `npm run build` (`vite build`)
3. **Security Checks:** `npm run verify:secrets`, `npm run audit:deps` (enforcing zero unapproved critical/high/moderate advisories and zero stale exceptions), `bun install --frozen-lockfile`
4. **Migration Verification:** `npx tsx scripts/qa-db-setup.ts` + `npm run db:migrate` executed **twice** on isolated PostgreSQL 16 to verify idempotency and checksum integrity
5. **Automated QA:** `npm run test:coverage -- --skip-db-setup`
6. **CI Release Authorization (`ci-release-authorization`):** Runs only after all upstream jobs pass; emits `release-authorization.json` bound to `github.sha` (uploaded as a 30-day artifact on `main`/`master` pushes). **No deployment workflow or CD manifest exists inside this repository.**

### Mandatory External CD Execution Sequence
1. **Verify CI Authorization:** Consume only commit SHAs whose `ci-release-authorization` job passed and whose `release-authorization.json` matches the target commit SHA.
2. **Build Immutable Artifact:** Build and push a digest-pinned container image (`sha256:...`) from the verified commit SHA.
3. **Run Migrations Before Traffic Cutover:** Execute `npm run db:migrate` against the target PostgreSQL database as a pre-traffic release job; abort rollout immediately if exit code != `0`.
4. **Enforce Storage & Runtime Contract:** Verify persistent volume mount (single-replica) or shared POSIX mount + `DOCUMENT_STORAGE_MODE=shared_posix` + accurate `DEPLOYMENT_REPLICAS` (multi-replica), plus `GEMINI_API_KEY`, `SQL_SSL=require` (TCP), and `TRUST_PROXY_HOPS`.
5. **Health & Readiness Gating:**
   - Liveness probe: `GET /api/health` -> HTTP `200` (`{"status":"ok"}`).
   - Readiness probe: `GET /api/ready` -> HTTP `200` (`{"status":"ready","checks":{"database":"ok"}}`; returns HTTP `503` on DB outage or during shutdown drain).
6. **Abort & Automatic Rollback on Probe Failure:** If any new revision fails startup validation, `/api/health`, `/api/ready`, or post-deploy auth smoke checks (`GET /api/documents/99999999` -> `401`, `GET /api/admin/documents` -> `401`), **abort traffic shift immediately** and keep 100% of traffic on the previous healthy revision.

---

## 4. Backup, Crash Recovery Matrix & Rollback

### 4.1 Backup & Restore
- **PostgreSQL:** Enable automated daily managed backups + continuous WAL Point-in-Time Recovery (PITR) with encrypted off-host snapshots.
- **Document Storage (`DOCUMENT_STORAGE_ROOT`):** Schedule synchronized volume snapshots matching PostgreSQL backup windows. After any restore, run `POST /api/admin/documents/reconcile` (with header `X-Admin-Confirm: ADMIN_RECONCILE_DOCUMENTS`) to identify any `missingDiskFiles` or orphaned files.

### 4.2 Failure & Crash Recovery Matrix (Verified by Failure-Injection Tests)
| Failure Scenario | System Behavior | Recovery Mechanism |
| :--- | :--- | :--- |
| Failure during `.pdf.tmp` staging write (`ENOSPC`/I/O error) | DB transaction never opened; `.tmp` unlinked in `catch`; returns safe `DocumentStorageError` | Immediate cleanup; stale `.tmp` files also swept by reconciler after grace window |
| Failure after atomic `rename()` before DB commit | PostgreSQL transaction rolls back; promoted `.pdf` immediately unlinked in `catch` | Zero orphaned rows or files |
| Sudden process `SIGKILL` / OOM between `rename()` and DB commit | PostgreSQL rolls back uncommitted row; unreferenced `.pdf` remains on disk | `document_orphan_reconciliation` verifies against PostgreSQL and removes after 10-minute grace window without touching committed files |
| PostgreSQL outage during `reconcileOrphanedDocumentFiles()` | Fails closed immediately before any `unlink` (both initial snapshot and per-file DB re-check) | Zero files deleted during DB outages |
| Storage volume unmounted / missing at runtime | Fails closed with HTTP `503 DOCUMENT_STORAGE_UNAVAILABLE` (no OS path leaked; no silent empty `mkdir`) | Restore volume mount and re-verify `/api/ready` + reconcile |
| Graceful `SIGTERM` / `SIGINT` | Flips `/api/ready` to `503`, stops new connections, aborts scheduler jobs, awaits pending AI quota finalizations, runs `UNLISTEN` & closes SSE streams, drains in-flight requests, closes PG pool | Zero dropped writes or leaked PG connections |

### 4.3 Rollback Procedure
- **Application Rollback:** Shift traffic back to the previous immutable container revision digest. All REST endpoints and response schemas preserve backward compatibility.
- **Database Rollback:** Migrations `0004`–`0011` are strictly additive and non-destructive; previous application revisions remain compatible without dropping tables or columns.

---

## 5. Architecture Proposal — Future Migration to Native Object Storage (GCS / S3)

*(Proposal only — current storage backend remains confined POSIX storage with zero breaking changes.)*

To eliminate shared POSIX volume requirements (`DOCUMENT_STORAGE_MODE=shared_posix`) for horizontally autoscaled Cloud Run / Kubernetes deployments:
1. **Storage Adapter Abstraction (`src/storage/documentBlobStore.ts`):** Introduce a narrow `DocumentBlobStore` interface (`putObject`, `headObject`, `getObjectStream`, `deleteObject`, `listKeys`) with two implementations: `PosixDocumentBlobStore` (current behavior) and `ObjectStorageDocumentBlobStore` (GCS or S3 SDK using IAM Workload Identity, no static keys).
2. **Schema Extension (Additive Migration):** Add `storage_backend` (`'posix' | 'gcs' | 's3'`, default `'posix'`) and `storage_bucket` (nullable) columns to `documents` so legacy and migrated records coexist safely.
3. **Upload Flow:** Validate PDF bytes + compute SHA-256 -> upload object to `documents/<uuid>.pdf` with server-side checksum precondition (`Content-MD5` / `crc32c` / `x-amz-checksum-sha256`) -> insert PostgreSQL `documents` row transactionally -> if DB commit fails, issue best-effort object delete (bucket lifecycle policy + scheduled orphan reconciler clean any `SIGKILL` leftovers).
4. **Zero-Downtime Phased Rollout:**
   - **Phase 1 (Dual-Read):** Deploy adapter reading `storage_backend` per row while continuing to write to POSIX.
   - **Phase 2 (Switch Writes):** Enable object storage writes for new uploads; run an idempotent background backfill job copying existing POSIX PDFs (verifying SHA-256 on copy) and updating `storage_backend` atomically.
   - **Phase 3 (Decommission POSIX):** Once `SELECT count(*) FROM documents WHERE storage_backend = 'posix'` reaches `0` and read smoke tests pass, unmount the shared POSIX volume.

