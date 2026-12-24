> **HISTORICAL RECORD — not current operational guidance.** This document records findings from the previous Express + PostgreSQL (Cloud SQL) + Vercel implementation and is preserved for audit traceability. Current architecture/deployment: [../ARCHITECTURE.md](../ARCHITECTURE.md), [../DEPLOYMENT.md](../DEPLOYMENT.md).

# FAHAMNI — Comprehensive Audit Findings & Remediation Status (FINAL)

**Date:** 2026-11-30  
**Status:** All 16 Findings (`6 P1`, `6 P2`, `4 P3`) **RESOLVED & VERIFIED**  
**Classification Scale:**
- **P0**: Critical exploitation or data-loss risk (`0` findings).
- **P1**: High security, financial, supply-chain, or availability risk (`6` findings — `6/6 RESOLVED`).
- **P2**: Important correctness, reliability, or architectural maintainability issue (`6` findings — `6/6 RESOLVED`).
- **P3**: Maintainability, performance, documentation, or UX improvement (`4` findings — `4/4 RESOLVED`).

---

## 1. Summary of Findings by Severity & Final Status

| Severity | Initial Count | Resolved | Open | Verification Suite |
| :--- | :---: | :---: | :---: | :--- |
| **P0 (Critical)** | 0 | 0 | 0 | Verified across all 12 QA suites |
| **P1 (High)** | 6 | 6 | 0 | `infra-production-security`, `auth-rbac-security`, `financial-security`, `ai-endpoint-security` |
| **P2 (Important)** | 6 | 6 | 0 | `infra-production-security`, `financial-security`, `db-atomicity`, `api-routes-integration` |
| **P3 (Improvement)** | 4 | 4 | 0 | `frontend-audit-verification`, `frontend-components`, `npm run audit:deps` |

---

## 2. Detailed Findings & Remediation Verification Ledger

### P1 — High Security, Financial, Supply-Chain & Availability Risks

#### [FINDING-P1-01] Unpinned GitHub Actions & Missing Least-Privilege Workflow Permissions — **RESOLVED (Prompt 1)**
- **Location:** `.github/workflows/ci.yml`, `.github/dependabot.yml`
- **Remediation:**
  - Pinned all GitHub Actions in `.github/workflows/ci.yml` to immutable 40-character commit SHAs (`actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683`, `actions/setup-node@39370e3970a6d050c480ffad4ff0ed4d3fdee5af`, `oven-sh/setup-bun@735343b667d3e6f658f44d0eca948eb6282f2b76`, `actions/upload-artifact@b4b15b8c7c6ac21ea08fcf65892d2ee8f75cf882`) with explicit version comments.
  - Added top-level `permissions: { contents: read }` and concurrency cancellation.
  - Created `.github/dependabot.yml` for weekly `npm` and `github-actions` security updates.
- **Verification:** `tests/infra-production-security.test.ts` (Test 9).

#### [FINDING-P1-02] CI Dependency Audit Threshold Masks High-Severity Advisories Without Policy Gate — **RESOLVED (Prompt 1)**
- **Location:** `scripts/audit-dependencies.ts`, `.github/workflows/ci.yml`, `package.json`
- **Remediation:**
  - Replaced `bun audit --audit-level=critical` with `npm run audit:deps` (`scripts/audit-dependencies.ts`), which fails on any unreviewed `high` or `critical` advisory (`blockedCount > 0`) and enforces mandatory justifications and expiration dates (`expiresOn: '2027-03-31'`) for documented transitive exceptions.
  - Standardized deterministic lockfile installation via `bun install --frozen-lockfile`.
- **Verification:** `npm run audit:deps` (`blockedCount: 0`) & `tests/infra-production-security.test.ts` (Test 9).

#### [FINDING-P1-03] Global 14 MB JSON Body Limit & Production CSP `'unsafe-eval'` Allowance — **RESOLVED (Prompt 2)**
- **Location:** `server.ts`, `src/middleware/httpSecurity.ts`
- **Remediation:**
  - Reduced the global `express.json` payload limit in `server.ts` from `14mb` to `DEFAULT_API_JSON_BODY_LIMIT = '256kb'`, mounting `largeJsonParser` (`14mb`) exclusively on the 3 multimodal/PDF upload routes (`POST /api/admin/exams/:examId/upload-pdf`, `POST /api/tutor/solve`, `POST /api/exam/grade`).
  - Removed `'unsafe-eval'` from production `documentCsp` in `src/middleware/httpSecurity.ts` while retaining it only in non-production Vite dev mode and preserving AI Studio preview iframe `frame-ancestors`.
- **Verification:** `tests/auth-rbac-security.test.ts` (Test 10) & `tests/infra-production-security.test.ts` (Test 4).

#### [FINDING-P1-04] Unbounded Outbound HTTP Fetch in Chargily Checkout & Conflicting Webhook Event Payload Detection — **RESOLVED (Prompt 4)**
- **Location:** `src/services/paymentGateway.ts`, `src/db/subscriptions.ts`, `src/routes/studentWorkspaceRoutes.ts`
- **Remediation:**
  - Added `EXTERNAL_CHECKOUT_TIMEOUT_MS = 10_000` with `AbortController` timeout enforcement in `createExternalCheckoutSession()`.
  - Added SHA-256 payload verification on duplicate `(provider, eventId)` webhook deliveries in `settleVerifiedPaymentEvent()`, returning `{ settled: false, duplicate: true, reason: 'CONFLICTING_EVENT_PAYLOAD' }` (`409 Conflict`) when a duplicate event ID carries a mutated payload digest.
- **Verification:** `tests/financial-security.test.ts` (Test 9).

#### [FINDING-P1-05] Post-Gemini Persistence Failure Can Leave AI Quota Committed When Database Write Fails — **RESOLVED (Prompt 5)**
- **Location:** `src/routes/tutorAndPracticeRoutes.ts`, `src/routes/studentWorkspaceRoutes.ts`
- **Remediation:**
  - Moved post-Gemini database persistence (`appendConversationExchange`, `gradeAndPersistExerciseAnswer`, `upsertMockExamSessionGrade`) inside the `executeWithAiQuota.run` callback across `/api/tutor/solve`, `/api/tutor/generate-artifact`, `/api/practice/submit-answer`, and `/api/exam/grade`. Any database write failure now triggers `releaseAiQuotaReservation()` automatically before `commitAiQuotaReservation()` executes.
- **Verification:** `tests/ai-endpoint-security.test.ts` (Test 8).

#### [FINDING-P1-06] Fixed-Duration Distributed Scheduler Leases Without Heartbeat Renewal or Deadline Guard — **RESOLVED (Prompt 3)**
- **Location:** `src/services/schedulerService.ts`
- **Remediation:**
  - Implemented periodic heartbeat lease renewal (`renewDistributedLease()`), ownership verification (`verifyDistributedLeaseOwnership()`), and a hard execution deadline (`maxExecutionMs`) via `AbortSignal` inside `runWithDistributedSchedulerLock()`.
- **Verification:** `tests/infra-production-security.test.ts` (Test 10).

---

### P2 — Correctness, Reliability & Architecture Issues

#### [FINDING-P2-01] Graceful Shutdown Does Not Await In-Flight AI / HTTP Requests Before Closing Database Pool — **RESOLVED (Prompt 3)**
- **Location:** `src/middleware/httpSecurity.ts`, `src/services/schedulerService.ts`, `server.ts`
- **Remediation:**
  - Added `createInFlightRequestTracker()` in `src/middleware/httpSecurity.ts` (returning `503 SERVICE_DRAINING` to new requests once draining starts) and `waitForActiveSchedulerJobs()` in `src/services/schedulerService.ts`, invoked during `SIGTERM`/`SIGINT` before `closeDatabasePool()`.
- **Verification:** `tests/infra-production-security.test.ts` (Test 10).

#### [FINDING-P2-02] Stale Pending Payments Lack Automated Expiration Sweep — **RESOLVED (Prompt 4)**
- **Location:** `src/db/subscriptions.ts`, `server.ts`
- **Remediation:**
  - Implemented `expireStalePendingPayments()` in `src/db/subscriptions.ts` and scheduled it inside the background maintenance loop in `server.ts`.
- **Verification:** `tests/financial-security.test.ts` (Test 9).

#### [FINDING-P2-03] Missing Standalone Idempotent Migration Runner & Additional Domain `CHECK` Constraints — **RESOLVED (Prompt 6)**
- **Location:** `migrations/0010_domain_constraints_and_ledger.sql`, `src/db/schema.ts`, `scripts/migrate.ts`, `scripts/qa-db-setup.ts`, `package.json`
- **Remediation:**
  - Added `migrations/0010_domain_constraints_and_ledger.sql` creating `schema_migrations` and 9 domain `CHECK` constraints across `documents`, `subscriptions`, `payments`, `wallet_ledger_entries`, and `scheduler_leases`.
  - Created standalone advisory-locked migration runner `scripts/migrate.ts` (`npm run db:migrate`) with SHA-256 checksum tamper detection (`MigrationChecksumMismatchError`).
- **Verification:** `tests/db-atomicity.test.ts` (Test 8) & `npm run db:migrate`.

#### [FINDING-P2-04] Monolithic `server.ts` Hinders Modularity & Maintainability — **RESOLVED (Prompt 7)**
- **Location:** `server.ts`, `src/routes/apiSchemas.ts`, `src/routes/aiRouteHelpers.ts`, `src/routes/accountAndAdminRoutes.ts`, `src/routes/studentWorkspaceRoutes.ts`, `src/routes/tutorAndPracticeRoutes.ts`
- **Remediation:**
  - Extracted 5 cohesive route and schema modules under `src/routes/`, reducing `server.ts` from 4,084 lines down to 381 lines while preserving `createApp()` dependency injection and 100% API compatibility.
- **Verification:** `tests/api-routes-integration.test.ts` (Test 9).

#### [FINDING-P2-05] Monolithic Frontend Bundle Due to Eager View Imports — **RESOLVED (Prompt 8)**
- **Location:** `src/App.tsx`
- **Remediation:**
  - Converted 12 secondary workspace views and heavy modals to `React.lazy` dynamic imports wrapped in `<Suspense>` with a localized trilingual status fallback (`role="status"`, `aria-live="polite"`), reducing the initial entry chunk by `514.53 kB` (`1,656.69 kB` -> `1,142.16 kB`) and emitting 12 on-demand view chunks.
- **Verification:** `tests/frontend-audit-verification.test.ts` (Test 7) & `npm run build`.

#### [FINDING-P2-06] Non-Admin Rate Limiting Coverage on Authentication Bootstrap & Mutation Routes — **RESOLVED (Prompt 2)**
- **Location:** `src/services/aiSecurityService.ts`, `src/routes/accountAndAdminRoutes.ts`
- **Remediation:**
  - Added `AdminBootstrapRateLimitError` and `enforceAdminBootstrapRateLimits()` enforcing PostgreSQL-backed per-user (`5 req / 15 min`) and per-IP (`10 req / 15 min`) sliding-window limits on `POST /api/admin/bootstrap`.
- **Verification:** `tests/auth-rbac-security.test.ts` (Test 10).

---

### P3 — Maintainability, Performance, Documentation & UX Improvements

#### [FINDING-P3-01 / FINDING-P3-03] Vite v8 `__dirname` Usage in ESM `vite.config.ts` — **RESOLVED (Prompt 8)**
- **Location:** `vite.config.ts`
- **Remediation:**
  - Replaced CommonJS `__dirname` with `const rootDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));`.
- **Verification:** `tests/frontend-audit-verification.test.ts` (Test 7).

#### [FINDING-P3-02] Documentation Discrepancies in `docs/TESTING.md` — **RESOLVED (Prompt 1 & Prompt 9)**
- **Location:** `docs/TESTING.md`, `docs/audit/*`
- **Remediation:**
  - Updated `docs/TESTING.md` to reference `migrations/0004_atomic_db_invariants.sql`–`migrations/0010_domain_constraints_and_ledger.sql`, UTC midnight quota rollover, `npm run audit:deps`, and `npm run db:migrate`.
- **Verification:** `docs/TESTING.md` & `docs/audit/PRODUCTION_READINESS.md`.

#### [FINDING-P3-04] Frontend Interactive View & Accessibility Regression Coverage — **RESOLVED (Prompt 8)**
- **Location:** `tests/frontend-components.test.ts`, `tests/frontend-audit-verification.test.ts`
- **Remediation:**
  - Added `UI 11` (`ExamArchiveView` taxonomy/catalog fetch and `Solve with AI` open callback) to `tests/frontend-components.test.ts` (`11/11` passing) and Test 7 (`React.lazy` + `<Suspense>` + `role="status"` + ESM `vite.config.ts`) to `tests/frontend-audit-verification.test.ts` (`7/7` passing).
- **Verification:** `npx tsx tests/frontend-audit-verification.test.ts && npx tsx tests/frontend-components.test.ts`.
