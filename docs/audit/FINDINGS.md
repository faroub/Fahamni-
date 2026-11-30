# FAHAMNI — Comprehensive Audit Findings & Remediation Roadmap (PROMPT 0)

**Date:** 2026-11-30  
**Classification Scale:**
- **P0**: Critical exploitation or data-loss risk.
- **P1**: High security, financial, supply-chain, or availability risk.
- **P2**: Important correctness, reliability, or architectural maintainability issue.
- **P3**: Maintainability, performance, documentation, or UX improvement.

---

## 1. Summary of Findings by Severity

- **P0 Findings:** `0` (All previously identified critical issues—hardcoded admin emails, client-trusted payment activation, non-atomic wallet debits, client-supplied grading scores, and unverified PDF path traversal—have already been remediated and covered by regression tests in Tasks 01–12).
- **P1 Findings:** `6`
- **P2 Findings:** `6`
- **P3 Findings:** `4`

---

## 2. Detailed Findings Inventory

### P1 — High Security, Financial, Supply-Chain & Availability Risks

#### [FINDING-P1-01] Unpinned GitHub Actions & Missing Least-Privilege Workflow Permissions (Target: Prompt 1)
- **Location:** `.github/workflows/ci.yml`
- **Evidence:**
  - Workflow steps use mutable tag references (`actions/checkout@v4`, `actions/setup-node@v4`, `oven-sh/setup-bun@v2`, `actions/upload-artifact@v4`) rather than immutable 40-character commit SHAs.
  - No top-level `permissions: { contents: read }` declaration is present, leaving the default `GITHUB_TOKEN` permissions broader than necessary.
  - No `.github/dependabot.yml` is configured for automated dependency and GitHub Actions updates.

#### [FINDING-P1-02] CI Dependency Audit Threshold Masks High-Severity Advisories Without Policy Gate (Target: Prompt 1)
- **Location:** `.github/workflows/ci.yml` (line 44), `package.json` (line 14)
- **Evidence:**
  - `.github/workflows/ci.yml` runs `bun audit --audit-level=critical`, which silently ignores `high` severity advisories (including `GHSA-m9gg-hp2v-232j` on `@grpc/grpc-js@1.9.16`).
  - `npm ci || bun install --frozen-lockfile` always fails on `npm ci` first because `package-lock.json` is not used in this repository (`bun.lock` is authoritative).
  - Transitive advisories that cannot be upgraded upstream need an explicit, machine-enforced audit script with documented justification and a mandatory review/expiration date so any new `high` or `critical` vulnerability immediately fails CI.

#### [FINDING-P1-03] Global 14 MB JSON Body Limit & Production CSP `'unsafe-eval'` Allowance (Target: Prompt 2)
- **Location:** `server.ts` (line 744), `src/middleware/httpSecurity.ts` (line 83)
- **Evidence:**
  - `server.ts` mounts `express.json({ limit: '14mb' })` globally across all routes, allowing unauthenticated or standard JSON routes to parse 14 MB payloads in memory before route-level middleware runs. Only multimodal upload endpoints (`/api/tutor/solve`, `/api/exam/grade`, `/api/admin/exams/:examId/upload-pdf`) require multi-megabyte JSON bodies.
  - `src/middleware/httpSecurity.ts` includes `'unsafe-eval'` in `script-src` even when `config.isProduction === true`. Production Vite builds do not require `'unsafe-eval'`.

#### [FINDING-P1-04] Unbounded Outbound HTTP Fetch in Chargily Checkout & Conflicting Webhook Event Payload Detection (Target: Prompt 4)
- **Location:** `src/services/paymentGateway.ts` (lines 159–182), `src/db/subscriptions.ts` (lines 1098–1121)
- **Evidence:**
  - `createExternalCheckoutSession()` calls `fetch(endpoint, ...)` without an `AbortController` / timeout signal. If the external Chargily gateway stalls, request handlers hang indefinitely.
  - In `settleVerifiedPaymentEvent()`, duplicate `(provider, eventId)` rows are ignored via `onConflictDoNothing`. If an identical `eventId` is re-sent with a *different* `payloadSha256` (conflicting payload for the same event ID), it should be explicitly detected, logged, and flagged rather than silently treated as a benign replay.

#### [FINDING-P1-05] Post-Gemini Persistence Failure Can Leave AI Quota Committed When Database Write Fails (Target: Prompt 5)
- **Location:** `server.ts` (`/api/tutor/solve` lines 2410–2445, `/api/tutor/generate-artifact` lines 2635–2667, `/api/practice/submit-answer` lines 2807–2870, `/api/exam/grade` lines 3572–3661)
- **Evidence:**
  - `executeWithAiQuota()` commits the quota reservation (`commitAiQuotaReservation`) immediately when `run()` returns the validated Gemini output.
  - The subsequent database persistence steps (`appendConversationExchange`, `gradeAndPersistExerciseAnswer`, `upsertMockExamSessionGrade`) execute *after* `executeWithAiQuota()` has already committed the quota to `CONSUMED`. If the database persistence step throws an error, the student receives a `500` error without their saved message/grade, yet 1 AI quota unit remains permanently consumed.

#### [FINDING-P1-06] Fixed-Duration Distributed Scheduler Leases Without Heartbeat Renewal or Deadline Guard (Target: Prompt 3)
- **Location:** `src/services/schedulerService.ts` (lines 14–155)
- **Evidence:**
  - `runWithDistributedSchedulerLock()` acquires a fixed-duration lease (`leaseTtlMs`, e.g., 55s–120s). If a background sweep (such as `peak_study_reminder_sweep` or `document_orphan_reconciliation`) takes longer than `leaseTtlMs`, the lease expires while the job is still running, allowing a second replica to acquire the lease and execute the same job concurrently.

---

### P2 — Correctness, Reliability & Architecture Issues

#### [FINDING-P2-01] Graceful Shutdown Does Not Await In-Flight AI / HTTP Requests Before Closing Database Pool (Target: Prompt 3)
- **Location:** `server.ts` (lines 3832–3889)
- **Evidence:**
  - During `SIGTERM`/`SIGINT`, `httpServer.close()` is initiated, and if active connections (such as an in-flight AI request) take a moment to finish, the shutdown sequence should track active in-flight requests cleanly before calling `closeDatabasePool()`.

#### [FINDING-P2-02] Stale Pending Payments Lack Automated Expiration Sweep (Target: Prompt 4)
- **Location:** `src/db/subscriptions.ts`
- **Evidence:**
  - External payments (`EDAHABIA`, `CIB`, `BARIDIMOB`) and `PENDING_PAYMENT` subscriptions that are abandoned by users at checkout without a webhook callback or manual cancel remain in `PENDING` / `PENDING_PAYMENT` status indefinitely.

#### [FINDING-P2-03] Missing Standalone Idempotent Migration Runner & Additional Domain `CHECK` Constraints (Target: Prompt 6)
- **Location:** `migrations/`, `src/db/schema.ts`, `scripts/qa-db-setup.ts`
- **Evidence:**
  - Incremental SQL migrations exist for `0004`–`0009`, but there is no `schema_migrations` ledger table or standalone production migration CLI script (`scripts/migrate.ts`) to apply and record migrations deterministically without invoking `drizzle-kit push --force`.
  - Several enum-like text columns (`documents.visibility`, `subscriptions.plan_tier`, `subscriptions.billing_cycle`, `payments.currency`, `wallet_ledger_entries.entry_type`, `scheduler_leases.last_status`) rely on application-layer validation rather than PostgreSQL `CHECK` constraints.

#### [FINDING-P2-04] Monolithic `server.ts` (3,900 Lines / 144 KB) Hinders Modularity & Maintainability (Target: Prompt 7)
- **Location:** `server.ts`
- **Evidence:**
  - All 59 Express route handlers, request validation schemas, SSE stream management, and startup seeding are co-located in `server.ts`, making isolated unit testing and code review harder.

#### [FINDING-P2-05] Monolithic Frontend Bundle (`1.64 MB` Single JS Chunk) Due to Eager View Imports (Target: Prompt 8)
- **Location:** `src/App.tsx`, `vite.config.ts`
- **Evidence:**
  - `src/App.tsx` statically imports all 12 views at startup, causing Vite to emit a single `1,644.51 kB` JavaScript bundle (`401.78 kB` gzipped). Lazy-loading heavy views (`AdminDashboardView`, `SideBySideViewerView`, `ActiveExamSessionView`, `AITutorView`, etc.) with `React.lazy` and `Suspense` + manual vendor chunks will substantially improve initial load performance.

#### [FINDING-P2-06] Non-Admin Rate Limiting Coverage on Authentication Bootstrap & Mutation Routes (Target: Prompt 2)
- **Location:** `server.ts` (`POST /api/admin/bootstrap`), `src/services/aiSecurityService.ts`
- **Evidence:**
  - Distributed PostgreSQL rate limiting (`consumeDistributedRateLimit`) currently protects the 6 AI endpoints, but `POST /api/admin/bootstrap` does not have an explicit per-IP/per-user brute-force rate limit bucket.

---

### P3 — Maintainability, Performance, Documentation & UX Improvements

#### [FINDING-P3-01] Vite v8 `__dirname` Deprecation Warning in `vite.config.ts` (Target: Prompt 8)
- **Location:** `vite.config.ts` (line 22)
- **Evidence:**
  - `path.resolve(__dirname, '.')` triggers Vite v8's native configLoader warning (`Use import.meta.dirname instead`).

#### [FINDING-P3-02] Documentation Discrepancies in `docs/TESTING.md` & `docs/DEPLOYMENT.md` (Target: Prompt 1 / Prompt 9)
- **Location:** `docs/TESTING.md` (lines 44, 80, 158–162), `docs/DEPLOYMENT.md` (line 32)
- **Evidence:**
  - References `drizzle/0004` instead of `migrations/0004`, mentions `Algiers (UTC+1)` instead of `UTC` for AI quota rollover, and references `npm audit` instead of the repository's Bun audit workflow.

#### [FINDING-P3-03] Frontend Accessibility & Focus Trap Refinements Across Secondary Modals (Target: Prompt 8)
- **Location:** `src/components/`, `src/views/`
- **Evidence:**
  - Primary modals have `role="dialog"` and `aria-modal="true"`, and further keyboard focus restoration and screen-reader live-region (`aria-live="polite"`) announcements during async AI grading/tutor loading states can be strengthened in Prompt 8.

#### [FINDING-P3-04] Unused / Redundant Transitive Dependencies in `package.json` (Target: Prompt 1)
- **Location:** `package.json`
- **Evidence:**
  - `@types/katex`, `@types/pdfkit`, `@types/pg`, and `drizzle-kit` are listed under `dependencies` rather than `devDependencies`.

---

## 3. Recommended Sequential Remediation Order

1. **PROMPT 1 (P1)**: Harden `.github/workflows/ci.yml` (pin Action SHAs, enforce `permissions: contents: read`, add `.github/dependabot.yml`, implement auditable dependency vulnerability gate with documented expiration dates, and align lockfile installation).
2. **PROMPT 2 (P1)**: Harden HTTP security & auth (`express.json` route-scoped size limits, remove `'unsafe-eval'` from production CSP, add rate-limiting on `/api/admin/bootstrap`, and add exploit-oriented regression tests).
3. **PROMPT 3 (P1/P2)**: Harden scheduler leases (heartbeat lease renewal + execution deadline + ownership verification) and graceful shutdown request draining.
4. **PROMPT 4 (P1)**: Harden payment gateway (`AbortSignal.timeout` on Chargily checkout requests, conflicting webhook payload detection on duplicate event IDs, stale pending payment expiration helper, and expanded financial edge-case tests).
5. **PROMPT 5 (P1)**: Ensure transactional/atomic coupling between AI quota consumption and post-Gemini persistence (`tutor`, `practice`, `exam/grade`) so persistence failures never burn student quota.
6. **PROMPT 6 (P1/P2)**: Add migration `0010` for remaining PostgreSQL `CHECK` constraints, add an idempotent migration runner with `schema_migrations` tracking, and test fresh/upgrade/rerun scenarios.
7. **PROMPT 7 (P2)**: Incrementally extract modular route and validation files from `server.ts` while preserving `createApp()` dependency injection and 100% API compatibility.
8. **PROMPT 8 (P2/P3)**: Code-split heavy React views, fix `vite.config.ts` `import.meta.dirname`, audit RTL/accessibility/loading states, and add frontend regression tests.
9. **PROMPT 9 (Mandatory Final Gate)**: Execute full independent verification and produce final production readiness reports.
