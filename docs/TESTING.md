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
  5. **Taxonomy Seeding**: Purges synthetic QA test profiles (`email LIKE '%.test'`, `email LIKE '%.local'`, `uid LIKE 'qa-%'`) and every exam that is not part of the deterministic fixture set, then seeds deterministic Algerian ONEC taxonomy (`BAC`, `BEM`, `UNIVERSITY`, `MATH`, `PHY`, `SNV`, `3AS`, `4AM`, `L1`, `USTHB`, baseline course & lesson) plus the three exam papers the browser suite asserts on (`qa-bac-math-suites-2024`, `qa-bac-se-physique-2023`, `qa-bem-math-2023`).
- **Why the exam purge matters**: the browser tier and `npm test` share the same `fahamni_test` database. The API, document-storage and DB-atomicity tiers publish synthetic papers and never delete them; because the archive sorts by year desc and then id desc, a leftover 2025/2026 paper always outranks the seeded fixtures and makes archive assertions non-deterministic. `seedDeterministicTaxonomy()` therefore removes every exam whose slug is not in `DETERMINISTIC_EXAM_SLUGS` (dependent rows cascade or null out via the schema's FK actions, and orphaned `favorites` rows for those exams are deleted first), leaving the shared database with exactly the same archive content on every run.
- Zero production customer data is ever read, copied, or mutated by tests.

### Isolated Document Storage (`createTempDocStorageRoot`)
- Document upload, PDF signature validation, orphan reconciliation, and streaming tests use `createTempDocStorageRoot()`, which points `DOCUMENT_STORAGE_ROOT` to an isolated `os.tmpdir()` directory (`fahamni-qa-docs-*`) and removes it on teardown.

---

## 3. External Service Mocking & Fault Injection

All external network dependencies are deterministically mocked at the dependency-injection boundary in `createApp()` (`server.ts`) and `tests/helpers/qaFixtures.ts`:

1. **Firebase Admin Authentication (`createMockTokenVerifier`)**:
   - Injected into `createApp({ verifyIdToken })` and `createRequireAuth({ verifyIdToken })`.
   - Supports verified tokens, unverified email tokens (`email_verified: false`), revoked session timestamps (`auth_time < tokensRevokedAt`), disabled accounts (`auth/user-disabled`), deleted accounts (`auth/user-not-found`), and expired tokens (`auth/id-token-expired`).
   - The browser E2E suite authenticates with `createE2eTokenVerifier({ salt })` (`tests/helpers/qaFixtures.ts`): bearer tokens have the shape `e2e.<uid>.<salt>` and the salt is generated at runtime by `scripts/run-browser-e2e.ts` with `crypto.randomBytes(32)`, so **no reusable credential or test token is ever committed to the repository**. The verifier compares SHA-256 digests through `crypto.timingSafeEqual`.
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

The Playwright browser test suite (`tests/browser/e2e-critical-workflows.spec.ts`) verifies full user interactions in real Chromium instances across desktop and mobile viewports.

### Browser Test Architecture & Runner (`scripts/run-browser-e2e.ts`)
- Automatically provisions `fahamni_test` DB and applies all migrations/seeds (`setupIsolatedQaDatabase()` + `assertIsolatedTestDatabase()`).
- Compiles a **dedicated E2E bundle** (`npm run build:e2e` -> `dist-e2e/`) instead of the audited production `dist/`, so the `verify:secrets` and `verify:bundle-budget` audits of the shipped bundle stay untouched.
- Starts the Express QA server on a dynamic port with `MOUNT_FRONTEND=true`, `SERVE_STATIC_DIST=true` and `FRONTEND_DIST_DIR=dist-e2e`.
- Injects the deterministic Gemini client through `startRealQaServer({ verifyIdToken: createE2eTokenVerifier({ salt }) })`.
- Spawns the Playwright test runner (`npx playwright test`) with `E2E_BASE_URL`, `E2E_TOKEN_SALT` and `SQL_DB_NAME` in the environment, and passes any extra CLI argument straight through (e.g. `npm run test:browser -- --project=desktop-chromium`).
- Spawns the child process **asynchronously** (`spawn`, never `spawnSync`): the QA server lives in the runner process, so a blocking spawn would starve the HTTP server and time out every navigation.
- **Failures-only Artifact Capture**: Videos, traces, and screenshots are captured **only on failure** in `test-results/` (`trace: 'retain-on-failure'`, `screenshot: 'only-on-failure'`, `video: 'retain-on-failure'`).
- **Deterministic Archive Fixture**: Archive assertions target the seeded paper `qa-bac-math-suites-2024` through card-scoped locators (the paper's own heading, never a list position), and the shared database is reset to exactly the three seeded papers by `seedDeterministicTaxonomy()` before the run. The suite therefore produces the same result whether it runs on a fresh database or immediately after `npm test` has published its own synthetic exams.

### Deterministic Firebase Mock (`tests/browser/mocks/`)
- The E2E build swaps the real SDK for local mocks through a Vite `resolve.alias` entry that is active **only** when `FAHAMNI_E2E_BUILD=true`; the production bundle keeps using the genuine `firebase/app` and `firebase/auth`.
- `firebaseAuthMock.ts` implements the exact slice of the SDK the app uses (`getAuth`, `onAuthStateChanged`, `signInWithPopup`, `signOut`) and persists the synthetic session in `sessionStorage`, mirroring Firebase browser persistence, so a reload keeps the user signed in.
- The synthetic identity is injected by the test through `window.__FAHAMNI_E2E_FIREBASE__`; the mock rejects a sign-in attempt that has no injected session.
- The suite provisions every synthetic account through the public API (`GET /api/me` + `PUT /api/me/profile`) and pins `preferredLang: 'en'` **before** the browser signs in. The product creates accounts with the Arabic default and `src/App.tsx` syncs the UI language from `account.preferredLang` as soon as the session hydrates, so pre-provisioning removes that race: the workspace renders in English from its very first frame on every load.

### Hermetic Network Policy
- Every request that does not target the QA server origin is aborted (`page.route`), so the run never depends on Google Fonts, the KaTeX CDN or any other third-party host.

### Configured Viewports (`playwright.config.ts`)
- **`desktop-chromium`**: `1280 x 800` (Desktop Chrome)
- **`mobile-chromium`**: `393 x 851` (Pixel 5 / Mobile Chrome touch)

### Workflows Verified
1. **Google Sign-In & Auth Gate**: `signInWithPopup` progression through the real `AuthGateView`, followed by a full page reload that preserves the session.
2. **3-Step Onboarding Wizard**: education level & branch, academic identity & wilaya, daily learning goal & AI tutor style.
3. **Route Refresh & Back/Forward Navigation**: Page reloads (`page.reload()`) and browser history traversal (`page.goBack()`, `page.goForward()`) over the custom History API router.
4. **Exam Archive Filtering & PDF Viewer**: program/branch filtering, filter reset, and opening `SideBySideViewerView` — the lazy chunk is fetched and `pdfjs` paints the first page on a real `<canvas>`.
5. **PDF Download**: Streaming the generated official paper PDF and validating the `.pdf` download event.
6. **AI Tutor Conversation & PDF Export**: A deterministic mocked Gemini answer rendered through KaTeX, exported as a `FAHAMNI_AI_Tutor_*.pdf` study sheet.
7. **Active Exam Simulation**: Wilaya Simulator modal, timed session, answer drafting, session reload persistence, and exit.
8. **Subscription & Top-Up Modal**: DZD plan catalog, wallet top-up tab, and modal `Escape` dismissal.
9. **Profile Settings**: Saving the student profile and verifying the `role="status"` success toast.
10. **Student RBAC Protection**: Direct `/admin` navigation rejection for a student account.
11. **Session Logout**: Clean session teardown, return to the sign-in gate, and a reload that must not restore the session.

### Running a Subset
```bash
# One project only
npm run test:browser -- --project=desktop-chromium

# A single workflow by title
npm run test:browser -- -g "logs out"

# The suite is also reachable from the main QA runner
npm test -- --suite=browser
```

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

The GitHub Actions workflow enforces four sequential/fan-in gates on every push and pull request to `main` with least-privilege permissions (`contents: read`), `persist-credentials: false`, and immutable 40-character commit SHA action pinning:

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
3. **`browser-e2e-suite`**:
   - Provisions its own isolated PostgreSQL 16 service container (`fahamni_test`) so the browser tier never shares state with the coverage tier.
   - Installs the Chromium engine (`npm run test:browser:install` -> `playwright install --with-deps chromium`).
   - Executes the Playwright critical-workflow suite in real Chromium (`npm run test:browser`) across the desktop (1280x800) and mobile (Pixel 5) projects, with Firebase and Gemini mocked deterministically.
   - Uploads `test-results/` and `playwright-report/` as artifacts **only when the job fails** (traces, screenshots and videos are captured on failure only).
   - The tier was integrated into CI only after it passed repeatedly and deterministically on a local machine.
4. **`ci-release-authorization`**:
   - Requires `build-verify-and-audit`, `qa-suite-and-coverage` and `browser-e2e-suite` to succeed (`result == 'success'`). Any typecheck, build, secret scan, supply-chain audit, unit/API/E2E test failure, or browser workflow failure blocks deployment.
   - The job certifies the gates and writes a release-authorization manifest; it performs **no deployment** itself.
