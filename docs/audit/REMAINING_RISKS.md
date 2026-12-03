# FAHAMNI — Remaining Operational & Architectural Risks

**Date:** 2026-12-03  
**Repository:** `faroub/Fahamni-`

All **P0**, **P1**, **P2**, and previously open **P3** code-level defects (including explicit KaTeX hardening, cross-replica SSE delivery via PostgreSQL `LISTEN`/`NOTIFY`, document storage crash hardening, CI migration idempotency, and stale dependency exception cleanup) have been remediated and verified with deterministic regression tests. The items below document real operational boundaries, infrastructure prerequisites, and residual architectural constraints that live outside application code alone.

---

## 1. Document Storage Topology & Multi-Replica Constraint
- **Current Architecture:** Uploaded exam PDFs are stored on a confined POSIX filesystem (`DOCUMENT_STORAGE_ROOT`, default `./storage/documents`) with metadata and SHA-256 checksums persisted in PostgreSQL (`documents`). Native object storage (GCS/S3) is not currently implemented (migration proposal documented in `docs/audit/PRODUCTION_READINESS.md` Section 5).
- **Enforcement Added:** `validateStartupEnvironment()` fails closed in production if `DEPLOYMENT_REPLICAS > 1` while `DOCUMENT_STORAGE_MODE=single_replica_local`, or if `DOCUMENT_STORAGE_MODE=shared_posix` is set without an explicit `DOCUMENT_STORAGE_ROOT`. `verifyDocumentStorageWritable()` probes writability at startup, `promoteAndVerifyStagedFile()` performs atomic rename + best-effort directory `fsync`, and read/reconcile paths fail closed with HTTP `503 DOCUMENT_STORAGE_UNAVAILABLE` (without OS path leaks or silent `mkdir`) if the mount disappears.
- **Residual Operational Risk:**
  - If an operator deploys multiple replicas behind a load balancer without setting `DEPLOYMENT_REPLICAS` accurately (leaving it at default `1`) and without mounting a shared POSIX volume, Replica B will be unable to read PDFs written to Replica A's local disk.
  - On single-replica deployments using ephemeral container storage rather than a persistent volume, container restarts will erase uploaded PDFs on disk.
- **Mitigation:** Enforce persistent disk mounting (single-replica) or shared POSIX mounting + `DOCUMENT_STORAGE_MODE=shared_posix` (multi-replica) in infrastructure-as-code manifests, and run `reconcileOrphanedDocumentFiles()` on schedule (every 6h).

## 2. External CD Deployment & Post-Deployment Probes Live Outside CI
- **Context:** `.github/workflows/ci.yml` terminates at `ci-release-authorization` (static analysis, build, secret scan, dependency audit, migration idempotency on PG 16, QA coverage, and commit-bound `release-authorization.json` artifact). No external CD workflow exists in this repository.
- **Residual Risk:** Misconfigured external deployment pipelines could skip `npm run db:migrate`, misconfigure reverse-proxy `TRUST_PROXY_HOPS`, or omit readiness probes (`GET /api/ready`).
- **Mitigation:** Enforce the mandatory External CD Integration Contract in `docs/audit/PRODUCTION_READINESS.md` (Section 3).

## 3. PostgreSQL Connection Budget & Pooler Mode for Cross-Replica SSE (`LISTEN`/`NOTIFY`)
- **Context:** Daily study-goal SSE real-time fan-out (`src/services/studyGoalPubSub.ts`) is now **multi-replica capable** via PostgreSQL `LISTEN`/`NOTIFY` using opaque SHA-256 recipient tags (no raw UIDs or study data on the channel) and DB-authoritative reconciliation on message receipt and listener reconnect.
- **Residual Operational Requirement:** Each replica uses 1 dedicated non-pooled `pg.Client` (`fahamni-sse-listener`) in addition to `SQL_POOL_MAX`. If a connection pooler such as PgBouncer is placed in front of PostgreSQL, it must use **Session Pooling** (or allow direct PostgreSQL connections for the listener) because Transaction Pooling does not support `LISTEN`/`NOTIFY`.

## 4. Upstream Gemini SDK Cancellation & External Provider Availability
- **Context:** AI tutoring, exam grading, and companion workflows use `@google/genai` targeting `gemini-4-hydrogen`, propagating `AbortSignal` (`config.abortSignal`) and checking cancellation prior to irreversible DB persistence inside `executeWithAiQuota()`.
- **Residual Risk:**
  - Runtime AI routes require `GEMINI_API_KEY` to be provisioned in the deployment secret manager (missing key fails closed with HTTP `503`).
  - Regional outages or rate-limit spikes in Google Gemini or Chargily Pay V2 temporarily affect live AI completions or external checkout session creation.
- **Mitigation:** Bounded timeouts (`GEMINI_TIMEOUT_MS`, `10s` Chargily checkout timeout), per-user and global AI concurrency semaphores, strict fail-closed payment validation, and deterministic quota/wallet rollback ensure zero student balance corruption during upstream faults.

## 5. Cooperative Cancellation Limit for Non-Cooperative Scheduled Tasks
- **Context:** `runWithDistributedSchedulerLock()` (`src/services/schedulerService.ts`) enforces explicit lease states (`OWNED`, `OWNERSHIP_UNCERTAIN`, `LOST`, `COMPLETED`), local expiry watchdogs, conditional lease finalization, zombie local slot fencing, and extended cooldown fencing when a task times out without settling.
- **Residual Risk:** JavaScript/Node.js cannot forcibly preempt a synchronous CPU infinite loop or a third-party async callback that ignores `AbortSignal` and performs raw SQL without calling `ctx.verifyOwnershipOrThrow()` / `ctx.runIrreversibleStep()`.
- **Mitigation:** All 5 registered jobs in `server.ts` enforce `AbortSignal` + `verifyOwnershipOrThrow()` checks and idempotent DB preconditions.

## 6. Reviewed Transitive Dependency Advisories (`reviewByDate: 2027-03-31`)
- **Context:** `scripts/audit-dependencies.ts` (`npm run audit:deps`) enforces **zero** critical advisories, **zero** unapproved high or moderate advisories, **zero** expired exceptions, and **zero** stale/unused exceptions. Obsolete `glob` exception `GHSA-3g3m-2fjr-6pw4` has been removed. All 3 parent packages (`firebase@13.4.0`, `drizzle-kit@0.31.11`, `c8@12.0.0`) are already on their latest published releases on npm.
- **Active Documented Exceptions (all expiring `2027-03-31`):**
  1. `@grpc/grpc-js` (`GHSA-m9gg-hp2v-232j`, high, `runtime-unreachable`): via `firebase@13.4.0 > @firebase/firestore@4.20.0 (~1.9.0) > @grpc/grpc-js@1.9.16`. FAHAMNI never imports `firebase/firestore` or gRPC server mTLS; server-side `firebase-admin@14.5.1` already uses patched `@grpc/grpc-js@1.14.7`.
  2. `esbuild` (`GHSA-67mh-4wv8-2f99`, moderate, `dev-only`): via `drizzle-kit@0.31.11 > @esbuild-kit/esm-loader > esbuild@0.18.20`. Dev-server-only advisory; `drizzle-kit` is never loaded in production runtime.
  3. `glob` (`GHSA-qxr8-q827-836c`, moderate, `dev-only`): via `c8@12.0.0 > test-exclude@8.0.0 > glob@13.0.7`. Test coverage CLI only.
  4. `minimatch` (`GHSA-g3hv-75wg-m249`, moderate, `dev-only`): via `c8@12.0.0 > test-exclude@8.0.0 > minimatch@10.2.6`. Test coverage CLI only.
  5. `minimatch` (`GHSA-c859-jr93-m5j4`, moderate, `dev-only`): via `c8@12.0.0 > test-exclude@8.0.0 > minimatch@10.2.6`. Test coverage CLI only.
- **Tracked Informational Low Advisory:** `@grpc/grpc-js` (`GHSA-f596-whhp-79r4`, low) via the same unused client `@firebase/firestore` transitive path.
- **Mitigation:** Keep `.github/dependabot.yml` enabled and merge upstream `firebase`, `drizzle-kit`, and `c8` releases once they lift transitive pins; the CLI audit gate fails automatically if any exception expires or becomes stale.

