# FAHAMNI — Remaining Operational & Architectural Risks

**Date:** 2026-12-01  
**Repository:** `faroub/Fahamni-`

All **P0**, **P1**, and **P2** code-level defects identified across the engineering and security remediation phases have been fixed and verified with deterministic regression tests. The items below document real operational boundaries, infrastructure prerequisites, and residual architectural risks that remain outside application code alone.

---

## 1. Document Storage Topology & Multi-Replica Constraint
- **Current Architecture:** Uploaded exam PDFs are stored on a confined POSIX filesystem (`DOCUMENT_STORAGE_ROOT`, default `./storage/documents`) with metadata and SHA-256 checksums persisted in PostgreSQL (`documents`). Native object storage (GCS/S3) is not implemented.
- **Enforcement Added:** `validateStartupEnvironment()` fails closed in production if `DEPLOYMENT_REPLICAS > 1` while `DOCUMENT_STORAGE_MODE=single_replica_local`, or if `DOCUMENT_STORAGE_MODE=shared_posix` is set without an explicit `DOCUMENT_STORAGE_ROOT`. `verifyDocumentStorageWritable()` verifies write/unlink readiness at boot.
- **Residual Operational Risk:**
  - If an operator deploys multiple replicas behind a load balancer without setting `DEPLOYMENT_REPLICAS` accurately (leaving it at default `1`) and without mounting a shared POSIX volume, Replica B will still be unable to read PDFs written to Replica A's local disk.
  - On single-replica deployments using ephemeral container storage rather than a persistent volume, container restarts will erase uploaded PDFs on disk (DB rows would remain until reconciled).
- **Mitigation:** Enforce persistent disk mounting (single-replica) or shared POSIX mounting + `DOCUMENT_STORAGE_MODE=shared_posix` (multi-replica) in infrastructure-as-code manifests, and run `reconcileOrphanedDocumentFiles()` on schedule (every 6h) to detect missing disk files (`missingDiskFiles`). Long-term roadmap: migrate backing blob storage to native object storage (GCS/S3) with streaming SHA-256 verification.

## 2. External CD Deployment & Post-Deployment Probes Live Outside CI
- **Context:** `.github/workflows/ci.yml` terminates at `ci-release-authorization` (static analysis, build, secret scan, dependency audit, migration test, and QA coverage). Actual container deployment, production `npm run db:migrate`, and post-deployment `/api/health` + `/api/ready` smoke probes are not executed by GitHub Actions.
- **Residual Risk:** Misconfigured external deployment pipelines could skip `npm run db:migrate`, misconfigure reverse-proxy `TRUST_PROXY_HOPS`, or omit readiness probes (`GET /api/ready`).
- **Mitigation:** Follow the mandatory CD runbook in `docs/audit/PRODUCTION_READINESS.md` (Section 3) and automate post-deployment health/readiness verification in the target cloud CD pipeline.

## 3. Upstream Gemini SDK Cancellation & External Provider Availability
- **Context:** AI tutoring, exam grading, and companion workflows use `@google/genai` targeting `gemini-4-hydrogen`. Outbound calls propagate `AbortSignal` (`config.abortSignal`) and check cancellation prior to irreversible DB persistence inside `executeWithAiQuota()`.
- **Residual Risk:**
  - If a network proxy or SDK transport delays honoring `AbortSignal` on an in-flight upstream HTTP request, the request may briefly consume upstream tokens after FAHAMNI times out, even though FAHAMNI strictly prevents late DB writes and defers/fences quota release until settlement (`awaitPendingAiQuotaFinalizations()`).
  - Regional outages or rate-limit spikes in Google Gemini or Chargily Pay V2 temporarily affect live AI completions or external checkout session creation.
- **Mitigation:** Bounded timeouts (`GEMINI_TIMEOUT_MS`, `10s` Chargily checkout timeout), per-user and global AI concurrency semaphores, strict fail-closed payment validation, and deterministic quota/wallet rollback ensure zero student balance corruption during upstream faults.

## 4. Cooperative Cancellation Limit for Non-Cooperative Scheduled Tasks
- **Context:** `runWithDistributedSchedulerLock()` (`src/services/schedulerService.ts`) enforces explicit lease states (`OWNED`, `OWNERSHIP_UNCERTAIN`, `LOST`, `COMPLETED`), local expiry watchdogs, conditional lease finalization, zombie local slot fencing, and extended cooldown fencing when a task times out without settling.
- **Residual Risk:** JavaScript/Node.js cannot forcibly preempt a synchronous CPU infinite loop or a third-party async callback that completely ignores `AbortSignal` and performs raw SQL without calling `ctx.verifyOwnershipOrThrow()` / `ctx.runIrreversibleStep()`.
- **Mitigation:** Every scheduled task registered in `server.ts` is explicitly coded and audited to check `ctx.signal.aborted` and `ctx.verifyOwnershipOrThrow()` immediately before irreversible operations, and uses idempotent database preconditions (`WHERE status = 'PENDING'`, unique daily dedupe keys, conditional `RESERVED` expiry).

## 5. Reviewed Transitive Dependency Advisories (`reviewByDate: 2027-03-31`)
- **Context:** `scripts/audit-dependencies.ts` (`npm run audit:deps`) blocks all `critical` and unapproved `high` advisories and enforces time-bounded exceptions expiring `2027-03-31` for 4 non-reachable/dev-only transitive advisories (`GHSA-m9gg-hp2v-232j` on `@grpc/grpc-js` via client `firebase`, `GHSA-67mh-4wv8-2f99` on `esbuild` via `drizzle-kit`, `GHSA-3g3m-2fjr-6pw4` on `glob` via `c8`, and `GHSA-g3hv-75wg-m249` on `minimatch` via `c8`).
- **Residual Risk:** CI will fail closed after `2027-03-31` unless upstream dependencies are upgraded or re-audited.
- **Mitigation:** Keep `.github/dependabot.yml` enabled and merge upstream `firebase`, `drizzle-kit`, and `c8` upgrades as released.

## 6. In-Memory Single-Process Rate-Limit / SSE Real-Time Fan-Out Scope
- **Context:** AI rate limits are backed by PostgreSQL (`ai_rate_limit_buckets`) and work across replicas. Daily study-goal SSE notifications (`src/services/studyGoalService.ts`) maintain in-process connection maps.
- **Residual Risk:** In a multi-replica deployment (`DEPLOYMENT_REPLICAS > 1`), an SSE client connected to Replica A will not immediately receive a `broadcastDailyGoalUpdate()` triggered by a PUT handled on Replica B (the client reconciles on next fetch/reconnect).
- **Mitigation:** Acceptable for non-critical UI goal indicator updates; if strict cross-replica live SSE push becomes required later, bridge via PostgreSQL `LISTEN`/`NOTIFY` or Redis Pub/Sub.
