# FAHAMNI — Automated Quality Assurance & Testing Guide

This document defines the automated testing architecture, isolated test database provisioning, external service mocking strategy, CI/deployment gate, and **actually measured** test and V8 code coverage results for the FAHAMNI platform.

---

## 1. Quick-Start Commands

All automated tests run against the isolated **`fahamni_test`** PostgreSQL database (`SQL_DB_NAME=fahamni_test`) and temporary filesystem storage directories so development/production data in `fahamni` is never modified.

```bash
# Start local PostgreSQL test container on port 5432
npm run test:db:start

# Run the complete 14-suite QA pipeline (provisions fahamni_test + runs unit, api, e2e & frontend suites)
npm test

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

## 4. Measured Test Suite Inventory (14 Suites / 112 Checks Passed)

The following results were measured by running `npm run test:coverage` (`scripts/run-qa-suite.ts --suite=all --coverage`) against `fahamni_test`:

| Tier | Test File | Checks Passed | Duration | Coverage Focus |
| :--- | :--- | :---: | :---: | :--- |
| **Unit** | `tests/auth-rbac-security.test.ts` | **9 / 9** | 6.96s | Removed hardcoded admin email, fail-closed bootstrap, privilege escalation block, last-admin protection, `X-Admin-Confirm` header, verified email, disabled/deleted/revoked accounts, concurrent `/api/me` sync, route auth audit |
| **Unit** | `tests/financial-security.test.ts` | **8 / 8** | 3.91s | Server-side catalog pricing, `PENDING` external checkouts, HMAC webhook verification, duplicate webhook replay safety, concurrent settlement locking, atomic `WALLET_DZD` deduction + ledger entry, insufficient funds rollback |
| **Unit** | `tests/ai-endpoint-security.test.ts` | **7 / 7** | 3.91s | Prompt-injection firewall, untrusted boundary nonces, strict Zod payload schemas, Base64/PDF/image magic-byte validation, body size caps, per-user/IP rate limits, hashed IP security audit logs |
| **Unit** | `tests/ai-quota.test.ts` | **9 / 9** | 11.52s | Atomic PostgreSQL quota reservation (`FREE=15`, `STUDENT_PRO=100`, `PREMIUM=500`), 20-request concurrency barrier, idempotency replay without double-counting, automatic refund on Gemini failure, admin override, deterministic UTC (`00:00:00Z`) midnight rollover |
| **Unit** | `tests/db-atomicity.test.ts` | **7 / 7** | 7.15s | Multi-step transaction rollback on mid-flight faults across tutor exchanges, practice grading, subscription activation, webhook settlement, document replacement, and admin role updates |
| **Unit** | `tests/practice-exam-security.test.ts` | **6 / 6** | 5.38s | Unpublished exercise/exam filtering, pre-submission `correctAnswer` stripping, quarter-point (`0.25`) & `maxScore` validation, mock exam score fabrication block, server-derived mock attempt persistence |
| **Unit** | `tests/tutor-persistence.test.ts` | **7 / 7** | 8.20s | Transactional user+assistant message pairs, accurate `messageCount`, cursor/offset pagination, strict conversation ownership (`404`), thread/message limits, stripped Base64 attachment blobs, idempotent retry recovery |
| **Unit** | `tests/learning-analytics.test.ts` | **7 / 7** | 5.18s | Single-source-of-truth `learning_activity_records`, actual vs estimated AI minutes separation, explicit UTC date boundaries, streak calculation, ONEC coefficient-weighted predicted BAC grade, mock exam separation |
| **Unit** | `tests/document-storage-security.test.ts` | **7 / 7** | 7.17s | Storage root path confinement, path traversal rejection, `%PDF-` header & `%%EOF` validation, `PUBLIC`/`AUTHENTICATED`/`PRIVATE` RBAC, atomic upload rollback on disk write failure, orphan cleanup, `Cache-Control: no-store` |
| **Unit** | `tests/infra-production-security.test.ts` | **7 / 7** | 3.10s | Startup env validation, production fail-fast on missing secrets, frontend bundle secret scan, HTTP security headers & CORS, `X-Correlation-Id`, structured logger redaction, advisory-locked scheduler, `/api/health` & `/api/ready` (`503` during shutdown) |
| **API** | `tests/api-routes-integration.test.ts` | **9 / 9** | 14.93s | Full HTTP integration across `/api/me*`, `/api/catalog/taxonomy`, `/api/admin/*`, `/api/exams/*`, `/api/documents/*`, `/api/tutor/*`, `/api/practice/*`, `/api/exam/grade`, `/api/learning/*`, `/api/dashboard/*`, `/api/progress/analytics`, `/api/achievements`, `/api/notifications*`, `/api/subscriptions/*`, `/api/payments/webhook` + unit tests for `notifications.ts` & `admin.ts` |
| **E2E** | `tests/e2e-critical-workflows.test.ts` | **12 / 12** | 10.85s | End-to-end verification of all 12 critical student & administrator workflows against a real HTTP server + `fahamni_test` |
| **Frontend** | `tests/frontend-audit-verification.test.ts` | **6 / 6** | 0.93s | Trilingual i18n dictionary parity (`ar`/`fr`/`en`), RTL layout & logical properties, KaTeX math renderer & PDF viewer safety, modal `role="dialog"`/`Escape` accessibility, zero `TODO`/placeholder handlers |
| **Frontend** | `tests/frontend-components.test.ts` | **10 / 10** | 7.31s | JSDOM + `@testing-library/react` behavioral tests for `MathText`, `AuthGateView`, `OnboardingView`, `Sidebar`, `TopBar`, `DashboardBadgesWidget`, `DailyGoalTrendsModal`, `SubscriptionModal`, `WilayaSimulatorModal`, `ProfileSettingsView` |
| **TOTAL** | **14 / 14 Suites Passing** | **111 / 111** | **96.50s** | **0 failures** |

---

## 5. Critical End-to-End Workflows Covered (`tests/e2e-critical-workflows.test.ts`)

1. **E2E 01 — Administrator Bootstrap & Content Management**: Auditable first-admin bootstrap (`/api/admin/bootstrap`), published & draft exam creation, PDF upload with `X-Admin-Confirm: ADMIN_UPLOAD_EXAM_PDF`, course/lesson/MCQ/problem-solving exercise creation.
2. **E2E 02 — Google Authentication & Verification Enforcement**: Rejects unverified Firebase tokens (`403 EMAIL_NOT_VERIFIED`) and auto-provisions verified Google students in PostgreSQL (`GET /api/me`).
3. **E2E 03 — Student Onboarding**: Completes the 3-step Algerian BAC onboarding flow (`PUT /api/me/onboarding`) and persists curriculum level, branch, wilaya, daily goal, and target grade.
4. **E2E 04 — Profile Updates & Escalation Guard**: Updates student profile preferences (`PUT /api/me/profile`) while blocking attempts to tamper with `creditsDzd` or `role` (`403 PRIVILEGE_ESCALATION_BLOCKED`).
5. **E2E 05 — Exam Archive Browsing & Bookmarks**: Lists published official exams (`GET /api/exams`), verifies draft exam exclusion (`404`), views exam detail by slug, and toggles favorites & bookmarks.
6. **E2E 06 — PDF Viewing & Downloading**: Streams inline PDF (`Content-Disposition: inline`) and attachment download (`?download=1`), verifying `%PDF-` bytes and atomic `downloadCount` increment.
7. **E2E 07 — Practice Exercises & Solution Protection**: Verifies `correctAnswer` is omitted before submission, grades an MCQ deterministically, and grades a written problem-solving solution via mocked Gemini AI within `[0, maxPoints]`.
8. **E2E 08 — AI Tutor Conversations & PDF Export**: Creates a conversation thread, executes multi-turn `/api/tutor/solve` exchanges with server-side history and idempotency keys, records message feedback, and exports the bilingual study sheet PDF (`/export-pdf`).
9. **E2E 09 — AI Exam Copy Grading & Mock Attempt Persistence**: Starts a timed mock session (`/api/practice/mock-sessions`), grades a multimodal answer sheet via `/api/exam/grade`, and records the server-derived mock attempt (`/api/practice/mock-attempts`).
10. **E2E 10 — Study Progress, Analytics & Achievements**: Logs lesson completion and a 70-minute study session, verifies single-source-of-truth analytics (`/api/progress/analytics`), and confirms achievement badge unlocking (`/api/achievements`).
11. **E2E 11 — Wallet Top-ups via Hosted Checkout & Signed Webhook**: Initiates a 2,000 DZD Edahabia top-up (`202 PENDING`) via mocked Chargily checkout and settles it atomically through a signed `HMAC-SHA256` webhook (`POST /api/payments/webhook`).
12. **E2E 12 — Subscription Activation via Wallet DZD**: Upgrades the student to `STUDENT_PRO` (`1,500 DZD`) using wallet balance (`WALLET_DZD`), verifying immediate `100 AI/day` entitlement and immutable `wallet_ledger_entries` records.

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

### Key Module Coverage Highlights
- `src/db/progress.ts`: **99.23%** statements / **86.79%** branches / **100%** functions
- `src/db/achievements.ts`: **98.30%** statements / **77.88%** branches / **100%** functions
- `src/db/learning.ts`: **95.22%** statements / **68.75%** branches / **100%** functions
- `src/services/aiQuotaService.ts`: **93.93%** statements / **75.36%** branches / **100%** functions
- `src/lib/envConfig.ts`: **93.66%** statements / **77.17%** branches / **100%** functions
- `src/db/leaderboard.ts`: **93.45%** statements / **60.00%** branches / **100%** functions
- `src/db/tutor.ts`: **93.15%** statements / **73.93%** branches / **94.73%** functions
- `src/middleware/httpSecurity.ts`: **92.98%** statements / **64.28%** branches / **100%** functions
- `src/services/studyCompanionService.ts`: **92.60%** statements / **50.00%** branches / **75.00%** functions
- `src/services/learningAnalyticsService.ts`: **92.33%** statements / **77.40%** branches / **100%** functions
- `src/services/gradingValidation.ts`: **91.70%** statements / **81.81%** branches / **100%** functions
- `src/db/users.ts`: **91.30%** statements / **59.09%** branches / **100%** functions
- `src/services/studyGoalService.ts`: **90.72%** statements / **74.63%** branches / **100%** functions
- `src/db/practice.ts`: **90.27%** statements / **67.83%** branches / **100%** functions
- `src/components/AuthGateView.tsx`: **99.65%** statements / **95.00%** branches / **100%** functions
- `src/views/WilayaSimulatorModal.tsx`: **97.52%** statements / **67.56%** branches
- `src/components/OnboardingView.tsx`: **96.42%** statements / **55.55%** branches
- `src/components/DailyGoalTrendsModal.tsx`: **94.22%** statements / **78.63%** branches

---

## 7. CI & Deployment Quality Gate (`.github/workflows/ci.yml`)

The GitHub Actions workflow enforces three sequential/fan-in gates on every push and pull request to `main` with least-privilege permissions (`contents: read`), `persist-credentials: false`, and immutable 40-character commit SHA action pinning:

1. **`build-verify-and-audit`**:
   - Installs dependencies deterministically from `bun.lock` (`bun install --frozen-lockfile`).
   - Runs TypeScript static verification (`npm run lint` -> `tsc --noEmit`).
   - Builds the production Vite bundle (`npm run build`).
   - Scans `dist/` to ensure zero backend secrets or private keys leak into client assets (`npm run verify:secrets`).
   - Audits dependencies (`npm run audit:deps` -> `scripts/audit-dependencies.ts`), failing closed on any `critical` advisory, any unapproved `high` advisory, or any documented exception past its `reviewByDate`.
2. **`qa-suite-and-coverage`**:
   - Provisions an isolated PostgreSQL 16 service container (`fahamni_test`).
   - Initializes schema, migrations (`migrations/0004` through `migrations/0009`), and academic taxonomy (`npx tsx scripts/qa-db-setup.ts`).
   - Executes all 14 automated test suites under `c8` V8 coverage (`npm run test:coverage -- --skip-db-setup`).
   - Uploads `coverage/qa-report.json`, `coverage/coverage-summary.json`, and `coverage/lcov.info` as CI artifacts.
3. **`deploy-gate`**:
   - Requires both `build-verify-and-audit` and `qa-suite-and-coverage` to succeed (`result == 'success'`). Any typecheck, build, secret scan, supply-chain audit, or test failure blocks deployment.
