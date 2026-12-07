# FAHAMNI — Automated Quality Assurance & Testing Guide

This document defines the automated testing architecture, isolated test database provisioning, external service mocking strategy, Playwright browser E2E test suite, CI/deployment gate, and **actually measured** test and V8 code coverage results for the FAHAMNI platform.

---

## 1. Quick-Start Commands

All automated tests run against the isolated **`fahamni_test`** PostgreSQL database (`SQL_DB_NAME=fahamni_test`) and temporary filesystem storage directories so development/production data in `fahamni` is never modified.

```bash
# Start local PostgreSQL test container on port 5432
npm run test:db:start

# Run the complete 15-suite QA pipeline (provisions fahamni_test + runs unit, api, e2e & frontend suites)
npm test

# Run Playwright Chromium Browser E2E Suite (Desktop 1280x800 & Mobile 390x844 viewports)
npm run test:browser

# Run individual test tiers
npm run test:unit       # 10 unit/domain security & persistence suites
npm run test:api        # Express API integration + DB helper suite
npm run test:e2e        # All 12 critical student & administrator E2E workflows
npm run test:frontend   # Static frontend audit + JSDOM React Testing Library suite (no PostgreSQL required)

# Run full QA suite with V8 code coverage (c8) -> writes coverage/qa-report.json, coverage-summary.json & lcov.info
npm run test:coverage

# Stop local PostgreSQL test container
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
- If PostgreSQL is unreachable or credentials fail, `npm test` outputs clear, copy-ready start instructions instead of emitting raw `ECONNREFUSED` process stack traces.
- The guard verifies that the active PostgreSQL database (`SELECT current_database()`) ends with `_test` (default: `fahamni_test`) and aborts immediately if pointed at `fahamni` or any non-test database.
- `scripts/qa-db-setup.ts` automatically executes five deterministic setup stages:
  1. **Preflight Connection Check**: Validates `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, and target `_test` database reachability.
  2. **Database Provisioning**: Connects to maintenance DB (`postgres`) and creates `fahamni_test` if missing.
  3. **Schema Sync**: Pushes Drizzle schema (`src/db/schema.ts`) via `drizzle-kit push --config=src/db/drizzle.config.ts`.
  4. **SQL Migrations**: Applies idempotent SQL constraint & index migrations (`migrations/0004_...sql` through `0011_...sql`).
  5. **Taxonomy Seeding**: Purges synthetic QA test profiles (`email LIKE '%.test'`, `email LIKE '%.local'`, `uid LIKE 'qa-%'`) and seeds deterministic Algerian ONEC taxonomy (`BAC`, `BEM`, `UNIVERSITY`, `MATH`, `PHY`, `SNV`, `3AS`, `4AM`, `L1`, `USTHB`, baseline course & lesson).
- Zero production customer data is ever read, copied, or mutated by tests.

### Isolated Document Storage (`createTempDocStorageRoot`)
- Document upload, PDF signature validation, orphan reconciliation, and streaming tests use `createTempDocStorageRoot()`, which points `DOCUMENT_STORAGE_ROOT` to an isolated `os.tmpdir()` directory (`fahamni-qa-docs-*`) and removes it on teardown.

---

## 3. External Service Mocking & Fault Injection

All external network dependencies are deterministically mocked at the dependency-injection boundary in `createApp()` (`server.ts`) and `tests/helpers/qaFixtures.ts`:

1. **Firebase Admin Authentication (`createMockTokenVerifier`)**:
   - Injected into `createApp({ verifyIdToken })` and `createRequireAuth({ verifyIdToken })`.
   - Supports verified tokens, unverified email tokens (`email_verified: false`), revoked session timestamps (`auth_time < tokensRevokedAt`), disabled accounts (`auth/user-disabled`), deleted accounts (`auth/user-not-found`), and expired tokens (`auth/id-token-expired`).
   - Browser E2E context uses `window.__E2E_MOCK_BEARER_TOKEN__` and `window.__E2E_MOCK_UID__` to authenticate browser sessions deterministically against the real Express backend.
2. **Google Gemini AI (`createMockGeminiClient`)**:
   - Injected into `createApp({ aiClient })` and `generateStudyCompanionRecommendation({ aiClient })`.
   - Deterministically responds to schema-validated endpoints (`/api/tutor/solve`, `/api/tutor/generate-artifact`, `/api/practice/submit-answer`, `/api/practice/hint`, `/api/exam/grade`, `/api/dashboard/study-companion`).
   - Supports fault-injection modes:
     - `'normal'`: valid structured JSON respecting ONEC `0.25`-point increments and authoritative exercise `maxScore`.
     - `'out-of-range-score'`: returns scores exceeding `maxScore` to verify server-side rejection (`502`) without corrupting student analytics.
     - `'malformed-json'`: returns invalid JSON to verify schema guard and automatic AI quota refund.
     - `'throw-error'`: simulates an upstream Gemini outage to verify quota reservation rollback (`releaseReservedAiQuota`).
3. **Chargily Pay / Payment Gateway (`withMockedFetch` & HMAC Signatures)**:
   - `withMockedFetch()` intercepts outbound `https://pay.chargily.net/...` checkout creation calls while passing local `http://127.0.0.1:<port>` test requests through to the real Express test server.
   - `signChargilyWebhook()` and `signTimestampedWebhook()` generate real `HMAC-SHA256` signatures verified against raw request bodies at `POST /api/payments/webhook`.

---

## 4. Playwright Browser E2E Suite (`npm run test:browser`)

The Playwright browser test suite (`tests/browser/e2e-browser-workflows.spec.ts`) verifies full user interactions in real Chromium instances across desktop and mobile viewports.

### Browser Test Architecture & Runner (`scripts/run-browser-e2e.ts`)
- Automatically provisions `fahamni_test` DB and applies all migrations/seeds.
- Compiles production static assets (`npm run build`) for fast, deterministic asset loading.
- Starts the Express QA server on a dynamic port (`0.0.0.0`) with `MOUNT_FRONTEND=true` and `SERVE_STATIC_DIST=true`.
- Spawns Playwright test runner (`npx playwright test`) pointing `E2E_BASE_URL` to the server instance.
- **Failures-only Artifact Capture**: Videos, traces, and screenshots are captured **only on failure** in `test-results/`.

### Configured Viewports (`playwright.config.ts`)
- **`desktop-chromium`**: `1280 x 800` (Desktop Chrome)
- **`mobile-chromium`**: `390 x 844` (Pixel 5 / Mobile Chrome touch)

### Workflows Verified
1. **Google Sign-In & Auth Gate**: Mock token injection and AuthGateView sign-in progression.
2. **3-Step Onboarding Wizard**: Cursus, academic identity, wilaya, daily goal, target grade, and dialect setup.
3. **Route Refresh & Back/Forward Navigation**: Page reloads (`page.reload()`) and browser history traversal (`page.goBack()`, `page.goForward()`).
4. **Exam Archive Filtering & PDF Viewer**: Filtering official papers by program/subject and opening `SideBySideViewerView`.
5. **PDF Download**: Streaming PDF files and validating `.pdf` file downloads.
6. **AI Tutor Conversation & PDF Export**: Multi-turn AI question solving, KaTeX rendering, and PDF study sheet export.
7. **Active Exam Simulation**: Wilaya Simulator modal, timed session, answer submission, session reload persistence, and exit.
8. **Subscription & Top-Up Modal**: DZD plan catalog, Chargily Edahabia/CIB top-up tab, and modal `Escape` dismissal.
9. **Profile Settings**: Updating student goals and verifying success toast feedback (`role="status"`).
10. **Student RBAC Protection**: Direct `/admin` navigation rejection and sidebar link concealment for student roles.
11. **Session Logout**: Clean session teardown and return to AuthGateView.

---

## 5. Measured Test Suite Inventory (15 Suites / 145 Checks Passed)

The following results were measured by running `npm test` against `fahamni_test`:

| Tier | Test File | Checks Passed | Duration | Coverage Focus |
| :--- | :--- | :---: | :---: | :--- |
| **Unit** | `tests/auth-rbac-security.test.ts` | **11 / 11** | 2.50s | Removed hardcoded admin email, fail-closed bootstrap, privilege escalation block, last-admin protection, `X-Admin-Confirm` header, verified email, disabled/deleted/revoked accounts, concurrent `/api/me` sync, route auth audit |
| **Unit** | `tests/financial-security.test.ts` | **12 / 12** | 2.17s | Server-side catalog pricing, `PENDING` external checkouts, HMAC webhook verification, duplicate webhook replay safety, concurrent settlement locking, atomic `WALLET_DZD` deduction + ledger entry, insufficient funds rollback |
| **Unit** | `tests/ai-endpoint-security.test.ts` | **9 / 9** | 3.19s | Prompt-injection firewall, untrusted boundary nonces, strict Zod payload schemas, Base64/PDF/image magic-byte validation, body size caps, per-user/IP rate limits, hashed IP security audit logs |
| **Unit** | `tests/ai-quota.test.ts` | **16 / 16** | 6.00s | Atomic PostgreSQL quota reservation (`FREE=15`, `STUDENT_PRO=100`, `PREMIUM=500`), 20-request concurrency barrier, idempotency replay without double-counting, automatic refund on Gemini failure, admin override, deterministic UTC (`00:00:00Z`) midnight rollover |
| **Unit** | `tests/db-atomicity.test.ts` | **8 / 8** | 2.22s | Multi-step transaction rollback on mid-flight faults across tutor exchanges, practice grading, subscription activation, webhook settlement, document replacement, and admin role updates |
| **Unit** | `tests/practice-exam-security.test.ts` | **6 / 6** | 1.66s | Unpublished exercise/exam filtering, pre-submission `correctAnswer` stripping, quarter-point (`0.25`) & `maxScore` validation, mock exam score fabrication block, server-derived mock attempt persistence |
| **Unit** | `tests/tutor-persistence.test.ts` | **7 / 7** | 2.63s | Transactional user+assistant message pairs, accurate `messageCount`, cursor/offset pagination, strict conversation ownership (`404`), thread/message limits, stripped Base64 attachment blobs, idempotent retry recovery |
| **Unit** | `tests/learning-analytics.test.ts` | **10 / 10** | 4.27s | Single-source-of-truth `learning_activity_records`, actual vs estimated AI minutes separation, explicit UTC date boundaries, streak calculation, ONEC coefficient-weighted predicted BAC grade, mock exam separation |
| **Unit** | `tests/document-storage-security.test.ts` | **11 / 11** | 2.02s | Storage root path confinement, path traversal rejection, `%PDF-` header & `%%EOF` validation, `PUBLIC`/`AUTHENTICATED`/`PRIVATE` RBAC, atomic upload rollback on disk write failure, orphan cleanup, `Cache-Control: no-store` |
| **Unit** | `tests/infra-production-security.test.ts` | **12 / 12** | 4.35s | Startup env validation, production fail-fast on missing secrets, frontend bundle secret scan, HTTP security headers & CORS, `X-Correlation-Id`, structured logger redaction, advisory-locked scheduler, `/api/health` & `/api/ready` (`503` during shutdown) |
| **API** | `tests/api-routes-integration.test.ts` | **10 / 10** | 3.97s | Full HTTP integration across `/api/me*`, `/api/catalog/taxonomy`, `/api/admin/*`, `/api/exams/*`, `/api/documents/*`, `/api/tutor/*`, `/api/practice/*`, `/api/exam/grade`, `/api/learning/*`, `/api/dashboard/*`, `/api/progress/analytics`, `/api/achievements`, `/api/notifications*`, `/api/subscriptions/*`, `/api/payments/webhook` + unit tests for `notifications.ts` & `admin.ts` |
| **E2E** | `tests/e2e-critical-workflows.test.ts` | **12 / 12** | 3.04s | End-to-end verification of all 12 critical student & administrator workflows against a real HTTP server + `fahamni_test` |
| **Frontend** | `tests/frontend-audit-verification.test.ts` | **5 / 5** | 1.17s | Trilingual i18n dictionary parity (`ar`/`fr`/`en`), RTL layout & logical properties, KaTeX math renderer & PDF viewer safety, modal `role="dialog"`/`Escape` accessibility, zero `TODO`/placeholder handlers |
| **Frontend** | `tests/frontend-components.test.ts` | **12 / 12** | 1.81s | JSDOM + `@testing-library/react` behavioral tests for `MathText`, `AuthGateView`, `OnboardingView`, `Sidebar`, `TopBar`, `DashboardBadgesWidget`, `DailyGoalTrendsModal`, `SubscriptionModal`, `WilayaSimulatorModal`, `ProfileSettingsView` |
| **Frontend** | `tests/frontend-routing.test.ts` | **4 / 4** | 1.07s | Client-side page ID mapping, URL path routing, history API pushState/replaceState, active exam configuration, and pending tutor request state persistence |
| **TOTAL** | **15 / 15 Suites Passing** | **145 / 145** | **42.04s** | **0 failures** |

---

## 6. Measured V8 Code Coverage (`c8`)

Measured across all application runtime modules (`server.ts`, `src/**/*.ts`, `src/**/*.tsx`, excluding `src/main.tsx` and `*.d.ts`) from `/coverage/coverage-summary.json`:

| Scope | Statements | Branches | Functions | Lines |
| :--- | :---: | :---: | :---: | :---: |
| **All Measured Files (Total)** | **84.01%** (26,786 / 31,884) | **66.96%** (2,830 / 4,226) | **74.14%** (390 / 526) | **84.01%** (26,786 / 31,884) |
| `src/data/*` (`curriculumData.ts`) | **100.00%** | **100.00%** | **100.00%** | **100.00%** |
| `src/middleware/*` (`auth.ts`, `httpSecurity.ts`) | **88.93%** | **72.14%** | **100.00%** | **88.93%** |
| `src/db/*` (15 database domain modules) | **88.56%** | **70.75%** | **70.04%** | **88.56%** |
| `src/services/*` (12 domain & AI services) | **85.34%** | **73.45%** | **92.26%** | **85.34%** |
| `src/views/*` (`ProfileSettingsView`, `WilayaSimulatorModal`) | **82.44%** | **65.38%** | **26.08%** | **82.44%** |
| `src/lib/*` (`envConfig`, `logger`, `api`, `i18n`, `firebase*`) | **81.11%** | **75.33%** | **82.05%** | **81.11%** |
| `src/components/*` (9 tested UI components) | **78.22%** | **61.67%** | **45.31%** | **78.22%** |
| `server.ts` (Express API & route handlers) | **67.14%** | **34.79%** | **75.00%** | **67.14%** |

---

## 7. CI & Deployment Quality Gate (`.github/workflows/ci.yml`)

The GitHub Actions workflow enforces three sequential/fan-in gates on every push and pull request to `main` with least-privilege permissions (`contents: read`), `persist-credentials: false`, and immutable 40-character commit SHA action pinning:

1. **`build-verify-and-audit`**:
   - Installs dependencies deterministically from `bun.lock` (`bun install --frozen-lockfile`).
   - Runs TypeScript static verification (`npm run lint` -> `tsc --noEmit`).
   - Builds the production Vite bundle (`npm run build`).
   - Scans `dist/` to ensure zero backend secrets or private keys leak into client assets (`npm run verify:secrets`).
   - Audits dependencies (`npm run audit:deps` -> `scripts/run-qa-suite.ts`), failing closed on any `critical` advisory, any unapproved `high` advisory, or any documented exception past its `reviewByDate`.
2. **`qa-suite-and-coverage`**:
   - Provisions an isolated PostgreSQL 16 service container (`fahamni_test`).
   - Initializes schema, migrations (`migrations/0004` through `migrations/0011`), and academic taxonomy (`npx tsx scripts/qa-db-setup.ts`).
   - Executes all 15 automated test suites under `c8` V8 coverage (`npm run test:coverage -- --skip-db-setup`).
   - Uploads `coverage/qa-report.json`, `coverage/coverage-summary.json`, and `coverage/lcov.info` as CI artifacts.
3. **`deploy-gate`**:
   - Requires both `build-verify-and-audit` and `qa-suite-and-coverage` to succeed (`result == 'success'`). Any typecheck, build, secret scan, supply-chain audit, or test failure blocks deployment.
