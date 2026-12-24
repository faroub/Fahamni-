# FAHAMNI — Automated Quality Assurance & Testing Guide

This document defines the automated testing architecture, isolated test database provisioning, external service mocking strategy, Playwright browser E2E test suite, CI/deployment gate, dependency audit policy (Bun vs npm), and **actually measured** live test and V8 code coverage results for the FAHAMNI platform.

---

## 1. Quick-Start Commands

All database-backed automated tests run against the isolated **PostgreSQL** `fahamni_test` database (`SQL_DB_NAME=fahamni_test`, enforced to end in `_test`) and temporary filesystem storage directories so development/production data in `fahamni` is never modified. Cloudflare-specific tests use mocked D1/R2 fixtures and do not require a database.

```bash
# Start the PostgreSQL test database (Docker Compose)
npm run test:db:start

# Run the complete QA pipeline (provisions fahamni_test + runs unit, api, e2e & frontend suites)
npm test

# Run Playwright Chromium Browser E2E Suite (Desktop 1280x800 & Mobile 393x851 viewports)
npm run test:browser

# Run individual test tiers
npm run test:unit       # 10 unit/domain security & persistence suites
npm run test:api        # Pages Functions API integration + DB helper suite
npm run test:e2e        # All 12 critical student & administrator E2E workflows
npm run test:frontend   # Static frontend audit + JSDOM React Testing Library suite (no D1 required)

# Run full QA suite with V8 code coverage (c8) -> writes coverage/qa-report.json, coverage-summary.json & lcov.info
npm run test:coverage

# Stop the PostgreSQL test database
npm run test:db:stop

# Full local CI gate (typecheck + production build + bundle secret scan + full QA suite with coverage)
npm run ci
```

To run a single test file directly during debugging:

```bash
SQL_DB_NAME=fahamni_test NODE_ENV=test SCHEDULER_ENABLED=false GEMINI_API_KEY=qa-mock-key npx tsx tests/<file>.test.ts
```

---

## 2. Isolated Test Database & Data Hygiene

### Database Isolation Guard & Preflight Check (`checkPostgresPreflight`)
- `scripts/run-qa-suite.ts` executes `checkPostgresPreflight(targetTestDb)` before initiating DB setup.
- If PostgreSQL is unreachable or credentials fail, `npm test` outputs clear, copy-ready start instructions instead of emitting raw connection stack traces.
- The guard verifies that the active test database ends with `_test` (default: `fahamni_test`) and aborts immediately if pointed at `fahamni` or any non-test database.
- `scripts/qa-db-setup.ts` automatically executes deterministic setup stages against PostgreSQL:
  1. **Preflight Connection Check**: Validates the PostgreSQL connection and target `_test` database reachability.
  2. **Database Provisioning**: Creates `fahamni_test` if missing.
  3. **Schema Sync**: Pushes the Drizzle PostgreSQL schema (`src/db/schema.ts`) via `drizzle-kit push`.
  4. **SQL Migrations**: Applies the PostgreSQL SQL migrations (`migrations/0001-0014*.sql`) via `scripts/migrate.ts`.
  5. **Taxonomy Seeding**: Purges synthetic QA test profiles (`email LIKE '%.test'`, `email LIKE '%.local'`, `uid LIKE 'qa-%'`) and seeds deterministic Algerian ONEC taxonomy (`BAC`, `BEM`, `UNIVERSITY`, `MATH`, `PHY`, `SNV`, `3AS`, `4AM`, `L1`, `USTHB`, baseline course & lesson).
- The D1 SQL files (`migrations/d1/*.sql`) are not used by the QA PostgreSQL setup; D1 is exercised by Cloudflare unit tests with mocked D1/R2 fixtures.
  5. **Taxonomy Seeding**: Purges synthetic QA test profiles (`email LIKE '%.test'`, `email LIKE '%.local'`, `uid LIKE 'qa-%'`) and seeds deterministic Algerian ONEC taxonomy (`BAC`, `BEM`, `UNIVERSITY`, `MATH`, `PHY`, `SNV`, `3AS`, `4AM`, `L1`, `USTHB`, baseline course & lesson).
- Zero production customer data is ever read, copied, or mutated by tests.

### Isolated Document Storage (`createTempDocStorageRoot`)
- Document upload, PDF signature validation, orphan reconciliation, and streaming tests use `createTempDocStorageRoot()`, which points `DOCUMENT_STORAGE_ROOT` to an isolated `os.tmpdir()` directory (`fahamni-qa-docs-*`) and removes it on teardown.

---

## 3. Dependency Audit Strategy & Lockfile Policy (Bun vs npm)

FAHAMNI enforces supply-chain dependency security gates using [`scripts/audit-dependencies.ts`](scripts/audit-dependencies.ts):

### Dual-Tool Audit Runner
- **Bun Execution**: When `bun` is installed on `PATH`, `scripts/audit-dependencies.ts` runs `bun audit --json` against [`bun.lock`](bun.lock).
- **npm Execution**: When running in a Node.js/npm environment where `bun` is absent, `scripts/audit-dependencies.ts` falls back to `npm audit --json` against [`package-lock.json`](package-lock.json).
- Both tools are normalized into a single canonical advisory evaluation schema (`RawBunAuditJson`), enforcing identical security policies:
  1. **Critical Severity**: Fails closed immediately (0 exceptions permitted).
  2. **High Severity**: Requires a documented exception in `DOCUMENTED_AUDIT_EXCEPTIONS`.
  3. **Unapproved Moderate**: Fails closed when `--fail-on-unapproved-moderate` is passed.
  4. **Stale Exceptions**: Fails closed if a documented exception matches zero active advisories.

---

## 4. Playwright Browser E2E Suite (`npm run test:browser`)

The Playwright browser test suite (`tests/browser/e2e-critical-workflows.spec.ts`) verifies full user interactions in real Chromium instances across desktop and mobile viewports.

### Browser Test Architecture & Runner (`scripts/run-browser-e2e.ts`)
- **Preflight Guards**:
  1. Validates required environment variables (`GEMINI_API_KEY`, `FIREBASE_PROJECT_ID`, `SQL_DB_NAME` ending in `_test`).
  2. Verifies D1 reachability via connection retries (`checkD1Preflight`).
  3. Verifies Playwright Chromium browser engine availability, automatically installing Chromium if missing.
  4. Starts the Pages Functions QA server on a dynamic port (`127.0.0.1:<port>`), preventing port conflicts.
  5. Pings `GET /api/health` to confirm server readiness before launching browser tests.
- **Dedicated E2E Bundle**: Compiles `dist-e2e/` with deterministic Firebase mocks while leaving production `dist/` untouched.
- **Failures-only Artifact Capture**: Videos, traces, and screenshots are captured **only on failure** in `test-results/` and `playwright-report/`. Generated browser artifacts are excluded from git by `.gitignore`.

### Configured Viewports (`playwright.config.ts`)
- **`desktop-chromium`**: `1280 x 800` (Desktop Chrome)
- **`mobile-chromium`**: `393 x 851` (Pixel 5 / Mobile Chrome touch)

---

## 5. Test suite inventory

The authoritative suite list is `ALL_SUITES` in `scripts/run-qa-suite.ts` (30 files). Pass counts and durations are printed by the runner at execution and, with `--coverage`, captured in `coverage/qa-report.json`; they are not hard-coded in this guide. Current inventory by tier:

- **Unit (24):** auth-rbac-security, financial-security, payment-security, ai-endpoint-security, ai-quota, db-atomicity, practice-exam-security, tutor-persistence, learning-analytics, document-storage-security, infra-production-security, qa-db-lifecycle, telemetry-security, structured-logger-security, mock-exam-hardening, doc-consistency, chargily-provider-contract, storage-failure-matrix, serverless-security, connection-config.unit, firebase-config.unit, cloudflare-functions-security, cloudflare-upload-r2-failure, deployment-config-audit.
- **API (1):** api-routes-integration.
- **E2E (1):** e2e-critical-workflows.
- **Frontend (4):** frontend-audit-verification, frontend-components, frontend-routing, browser-storage.

> **Historical snapshot:** The table below is a previously recorded run and is superseded by the runtime-generated results above. Regenerate current numbers with `npm run test:coverage` (or a tier script) and read `coverage/qa-report.json`.

## 5a. Historical measured table (superseded)

| Tier | Test File | Checks Passed | Duration | Coverage Focus |
| :--- | :--- | :---: | :---: | :--- |
| **Unit** | `tests/auth-rbac-security.test.ts` | **11 / 11** | 1.55s | Firebase token verification, email verification gate, deactivated user block, privileged field mass-assignment rejection, distributed bootstrap rate limit (`429`) |
| **Unit** | `tests/financial-security.test.ts` | **12 / 12** | 1.16s | Chargily V2 HMAC-SHA256 webhooks, replay window, conflicting payload detection, concurrent wallet double-spend prevention |
| **Unit** | `tests/ai-endpoint-security.test.ts` | **9 / 9** | 2.55s | Prompt-injection firewall, strict Zod payload schemas, Base64/PDF magic-byte validation, body size caps, per-user/IP rate limits |
| **Unit** | `tests/ai-quota.test.ts` | **16 / 16** | 4.03s | Atomic D1 quota reservation (`FREE=15`, `STUDENT_PRO=100`, `PREMIUM=500`), concurrency barrier, Gemini failure quota refund, UTC midnight rollover |
| **Unit** | `tests/db-atomicity.test.ts` | **8 / 8** | 1.47s | D1 transactional invariants, parallel quota reservations, concurrent streak updates, idempotent migration runner, 9 domain `CHECK` constraints |
| **Unit** | `tests/practice-exam-security.test.ts` | **6 / 6** | 1.19s | Unpublished exercise/exam filtering, pre-submission `correctAnswer` stripping, quarter-point (`0.25`) & `maxScore` validation |
| **Unit** | `tests/tutor-persistence.test.ts` | **7 / 7** | 1.39s | Transactional user+assistant message pairs, cursor/offset pagination, strict conversation ownership (`404`), attachment stripping |
| **Unit** | `tests/learning-analytics.test.ts` | **10 / 10** | 2.80s | Single-source-of-truth `learning_activity_records`, actual vs estimated AI minutes, streak calculation, ONEC predicted grade |
| **Unit** | `tests/document-storage-security.test.ts` | **11 / 11** | 1.96s | R2 storage root path confinement, path traversal rejection, `%PDF-` header & `%%EOF` validation, `PUBLIC`/`AUTHENTICATED`/`PRIVATE` RBAC, orphan cleanup |
| **Unit** | `tests/infra-production-security.test.ts` | **12 / 12** | 4.41s | Startup env validation, production fail-fast on missing secrets, frontend bundle secret scan, HTTP security headers, CORS, structured logger redaction |
| **Unit** | `tests/qa-db-lifecycle.test.ts` | **4 / 4** | 0.26s | D1 connection refusal handling, startup delay retry loop, non-test DB name refusal, D1 advisory lock concurrency guard |
| **Unit** | `tests/telemetry-security.test.ts` | **6 / 6** | 1.44s | Anonymized Web Vitals telemetry, PII exclusion, batch size limits, duplicate deduplication, observer cleanup |
| **Unit** | `tests/structured-logger-security.test.ts` | **4 / 4** | 0.51s | Structured logger correlation ID binding, token/API-key redaction, SQL password masking, sanitized 500 error responses |
| **Unit** | `tests/mock-exam-hardening.test.ts` | **4 / 4** | 1.09s | Strict Zod simulation config parsing, tampered duration rejection, server-side deadline enforcement, storage purge on logout |
| **API** | `tests/api-routes-integration.test.ts` | **10 / 10** | 2.62s | Full HTTP integration across `/api/me*`, `/api/catalog/taxonomy`, `/api/admin/*`, `/api/exams/*`, `/api/tutor/*`, `/api/practice/*`, `/api/subscriptions/*`, `/api/payments/webhook` |
| **E2E** | `tests/e2e-critical-workflows.test.ts` | **12 / 12** | 1.98s | End-to-end student onboarding, exam solving, practice grading, wallet checkout, and admin governance workflows |
| **Frontend** | `tests/frontend-audit-verification.test.ts` | **5 / 5** | 1.18s | Trilingual i18n dictionary parity (`ar`/`fr`/`en`), RTL layout & logical properties, KaTeX math renderer safety, `parseApiJson` 502/404 handling |
| **Frontend** | `tests/frontend-components.test.ts` | **12 / 12** | 1.95s | JSDOM + `@testing-library/react` tests for `MathText`, `AuthGateView`, `OnboardingView`, `Sidebar`, `TopBar`, `DashboardBadgesWidget`, `DailyGoalTrendsModal`, `SubscriptionModal`, `WilayaSimulatorModal`, `ProfileSettingsView` |
| **Frontend** | `tests/frontend-routing.test.ts` | **4 / 4** | 1.15s | Client-side page ID mapping, URL path routing, history API pushState/replaceState, active exam configuration persistence |
| **TOTAL** | **19 / 19 Suites Passing** | **163 / 163** | **34.80s** | **0 failures** |

---

## 6. Code coverage (`c8`)

Coverage is produced by `npm run test:coverage` (c8 V8 coverage) and summarized in `coverage/coverage-summary.json` / `coverage/lcov.info`; the authoritative numbers are those from the latest run, not values hard-coded here. The table below is a historical snapshot.

> **Historical snapshot:** The percentages below were recorded in an earlier run and are superseded by the current `coverage/coverage-summary.json`.

| Scope | Statements | Branches | Functions | Lines |
| :--- | :---: | :---: | :---: | :---: |
| **All Measured Files (Total)** | **84.47%** | **67.66%** | **75.79%** | **84.47%** |
| `src/data/*` (`curriculumData.ts`) | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| `src/middleware/*` (`auth.ts`, `httpSecurity.ts`) | **89.47%** | **70.78%** | **70.96%** | **89.47%** |
| `src/db/*` (database domain modules) | **88.68%** | **70.00%** | **100.00%** | **88.68%** |
| `src/services/*` (domain & AI services) | **85.29%** | **70.51%** | **100.00%** | **85.29%** |
| `src/views/*` (`ProfileSettingsView`, `WilayaSimulatorModal`, etc.) | **82.49%** | **31.11%** | **33.33%** | **82.49%** |
| `src/lib/*` (`envConfig`, `logger`, `api`, `i18n`, `firebase*`) | **80.02%** | **71.64%** | **100.00%** | **80.02%** |
| `src/components/*` (UI components) | **79.18%** | **60.52%** | **53.84%** | **79.18%** |
| `functions/api/_shared.ts` (D1 DB factory, auth, response helpers) | **100.00%** | **100.00%** | **100.00%** | **100.00%** |

---

## 7. CI & Deployment Quality Gate

The GitHub Actions workflow enforces sequential gates on every push and pull request to `main`:

1. **`build-verify-and-audit`**:
   - Installs dependencies deterministically from `bun.lock` (`bun install --frozen-lockfile`).
   - Runs TypeScript static verification (`npm run lint` -> `tsc --noEmit`).
   - Builds the production Vite bundle (`npm run build`).
   - Scans `dist/` to ensure zero backend secrets or private keys leak into client assets (`npm run verify:secrets`).
   - Audits dependencies (`npm run audit:deps` -> `scripts/audit-dependencies.ts`), failing closed on any `critical` advisory, any unapproved `high` advisory, or any documented exception past its `reviewByDate`.
2. **`qa-suite-and-coverage`**:
   - Provisions an isolated PostgreSQL test database (`fahamni_test`, enforced to end in `_test`) via Docker Compose.
   - Syncs the PostgreSQL schema (`drizzle-kit push`), applies PostgreSQL migrations (`migrations/0001-0014*.sql`), and seeds academic taxonomy (`npx tsx scripts/qa-db-setup.ts`).
   - Executes all automated test suites under `c8` V8 coverage (`npm run test:coverage -- --skip-db-setup`).
   - Uploads `coverage/qa-report.json`, `coverage/coverage-summary.json`, and `coverage/lcov.info` as CI artifacts.
3. **`deploy-gate`**:
   - Requires both `build-verify-and-audit` and `qa-suite-and-coverage` to succeed (`result == 'success'`). Any typecheck, build, secret scan, supply-chain audit, or test failure blocks deployment.

---

## 8. Frontend Performance Budgets & Anonymized Telemetry

FAHAMNI enforces strict multi-chunk bundle budgets and privacy-preserving runtime performance telemetry:

### Bundle Budget Enforcement (`npm run verify:bundle-budget` -> `scripts/verify-bundle-budget.ts`)
* **Initial Entry JavaScript (`index-*.js`)**: `356.65 KB` (Budget: `<= 450 KB`)
* **Initial CSS (`index-*.css`)**: `120.70 KB` (Budget: `<= 150 KB`)
* **Largest Route Chunk (`AdminDashboardView-*.js`)**: `57.60 KB` (Budget: `<= 100 KB`)
* **PDF Worker (`pdf.worker.min-*.mjs`)**: `1242.10 KB` (Budget: `<= 1500 KB` — loaded lazily on PDF viewer open only)
* **Vendor PDF (`vendor-pdf-*.js`)**: `432.67 KB` (Budget: `<= 600 KB` — loaded lazily on PDF viewer open only)
* **Vendor KaTeX (`vendor-katex-*.js`)**: `252.98 KB` (Budget: `<= 350 KB` — loaded lazily on math view open only)
* **Vendor Firebase (`vendor-firebase-*.js`)**: `96.22 KB` (Budget: `<= 150 KB`)

### Anonymized Telemetry (`src/lib/performanceTelemetry.ts` & `POST /api/telemetry/performance`)
* **Environment Configuration**:
  * **Development & Production**: Enabled automatically (`VITE_ENABLE_TELEMETRY !== 'false'`). Buffered client metrics flush periodically (every 30s) and on route unload / page hide via `navigator.sendBeacon('/api/telemetry/performance')` or `fetch({ keepalive: true })`.
  * **Test Environment**: Isolated unit test harness runs with deterministic in-memory buffers; observer cleanup is triggered via `cleanupCoreWebVitalsTelemetry()`.
* **PII Exclusion Guarantee**: Zero student UIDs, email addresses, prompt text, document filenames, or query parameters are collected or accepted by schema validation.
* **Backend Endpoint & Database Ingestion**:
  * `POST /api/telemetry/performance` validates batches (max 50 metrics, payload <= 64 KB) with `performanceTelemetryPayloadSchema`.
  * Rate-limited to 30 requests/min per IP via `enforceAiRateLimits()`.
  * Persisted to D1 `telemetry_performance_records` via `recordTelemetryPerformanceBatch()`.
* **Core Web Vitals Observer**: Measures `LCP` (<= 2500ms), `FCP` (<= 1800ms), `CLS` (<= 0.1), `TTFB` (<= 800ms), and `INP` (<= 200ms).
* **Route Load & Observer Cleanup**: Measures dynamic chunk load durations via `lazyTrackedRoute()`. Calling `cleanupCoreWebVitalsTelemetry()` disconnects all active `PerformanceObserver` instances.
