# FAHAMNI — Engineering & Security Baseline Report (PROMPT 0)

**Date:** 2026-11-30  
**Repository:** `faroub/Fahamni-`  
**Target Branch:** `main`  
**Assessment Mode:** Read-Only Technical Baseline (Zero Application Code Modified)

---

## 1. Executive Summary

This baseline assessment establishes the verified technical, security, database, and quality assurance state of the FAHAMNI platform prior to sequential remediation (Prompts 1–9).

- **TypeScript Static Typecheck (`npm run lint`)**: **PASSED** (`tsc --noEmit`, exit code `0`, 0 errors).
- **Production Frontend Bundle Build (`npm run build`)**: **PASSED** (`vite build`, exit code `0`, 1,713 modules transformed in `1.45s`).
- **Frontend Bundle Secret Scan (`npm run verify:secrets`)**: **PASSED** (exit code `0`, 3 built files scanned, 0 leaked server secrets or private keys).
- **Automated QA & Coverage Suite (`npm run test:coverage`)**: **PASSED** (`14 / 14` test suites, `111 / 111` checks passed, `0` failed, total duration `96.50s` against isolated `fahamni_test` PostgreSQL database).
- **Measured V8 Code Coverage (`c8`)**: **84.01% Statements** (`26,786 / 31,884`), **66.96% Branches** (`2,830 / 4,226`), **74.14% Functions** (`390 / 526`), **84.01% Lines** (`26,786 / 31,884`).
- **Dependency Vulnerability Audit (`npm run audit:deps` / `bun audit`)**: **5 transitive advisories reported** (`1 high`, `3 moderate`, `1 low` — exit code `1` on unfiltered `bun audit`, exit code `0` on `bun audit --audit-level=critical`).

---

## 2. Baseline Command Execution Results

### 2.1 `npm run lint`
- **Command:** `tsc --noEmit`
- **Exit Code:** `0`
- **Output:** Clean (0 TypeScript errors or warnings).

### 2.2 `npm run build`
- **Command:** `vite build`
- **Exit Code:** `0`
- **Output Summary:**
  - `dist/index.html`: `1.67 kB` (gzip: `0.74 kB`)
  - `dist/assets/index-D9S-1aoS.css`: `151.45 kB` (gzip: `25.80 kB`)
  - `dist/assets/index-BqseSPSZ.js`: `1,644.51 kB` (gzip: `401.78 kB`)
  - KaTeX font assets: 60 `.woff2` / `.woff` / `.ttf` files (`4.42 kB` – `63.63 kB`)
- **Build Warnings Observed:**
  1. `vite.config.ts:22:40` uses `__dirname`, which triggers a Vite v8 native config loader deprecation warning (`Use import.meta.dirname instead`).
  2. Monolithic client chunk warning: `dist/assets/index-BqseSPSZ.js` is `1,644.51 kB` (> 500 kB threshold) due to eager static imports of all views in `src/App.tsx`.

### 2.3 `npm run verify:secrets`
- **Command:** `tsx scripts/verify-bundle-secrets.ts`
- **Exit Code:** `0`
- **Output:** `{"event":"bundle_secret_scan_passed","scannedFiles":3}`
- **Verified Checks:** Confirms no server environment variable identifiers (`GEMINI_API_KEY`, `SQL_PASSWORD`, `SQL_ADMIN_PASSWORD`, `CHARGILY_API_KEY`, `CHARGILY_WEBHOOK_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `ADMIN_BOOTSTRAP_TOKEN`, `FIREBASE_SERVICE_ACCOUNT`), no live secret values, no PEM private keys, no PostgreSQL connection URIs, and no `firebase-admin` imports appear in `dist/`.

### 2.4 `npm run audit:deps` (`bun audit`)
- **Command:** `bun audit`
- **Exit Code:** `1` (5 transitive advisories: 1 high, 3 moderate, 1 low)
- **Reported Advisories:**
  1. **HIGH** — `@grpc/grpc-js@1.9.16` (via `firebase > @firebase/firestore-compat > @firebase/firestore` and `firebase-admin > @google-cloud/firestore > google-gax`): `GHSA-m9gg-hp2v-232j` (`<1.13.6`).
  2. **LOW** — `@grpc/grpc-js@1.9.16`: `GHSA-f596-whhp-79r4` (`<1.13.6`).
  3. **MODERATE** — `esbuild@0.18.20` (via `drizzle-kit > esbuild`): `GHSA-67mh-4wv8-2f99` (`<=0.24.2`). Direct dev dependency `esbuild` is `^0.25.0`.
  4. **MODERATE** — `glob@13.0.7` (via `c8 > test-exclude > glob`): `GHSA-3g3m-2fjr-6pw4` (`>=9.0.0 <=14.0.1`).
  5. **MODERATE** — `minimatch@10.2.6` (via `c8 > test-exclude > glob > minimatch`): `GHSA-g3hv-75wg-m249` (`>=7.0.0 <11.0.1`).

### 2.5 `npm run test:coverage`
- **Command:** `tsx scripts/run-qa-suite.ts --suite=all --coverage`
- **Exit Code:** `0`
- **Database:** `fahamni_test` (isolated PostgreSQL test database enforced by `assertIsolatedTestDatabase()`)
- **Results by Suite:**

| Suite Tier | Test File | Status | Checks Passed | Duration |
| :--- | :--- | :---: | :---: | :---: |
| `unit` | `tests/auth-rbac-security.test.ts` | PASS | 9 / 9 | 6.96s |
| `unit` | `tests/financial-security.test.ts` | PASS | 8 / 8 | 3.91s |
| `unit` | `tests/ai-endpoint-security.test.ts` | PASS | 7 / 7 | 3.91s |
| `unit` | `tests/ai-quota.test.ts` | PASS | 9 / 9 | 11.52s |
| `unit` | `tests/db-atomicity.test.ts` | PASS | 7 / 7 | 7.15s |
| `unit` | `tests/practice-exam-security.test.ts` | PASS | 6 / 6 | 5.38s |
| `unit` | `tests/tutor-persistence.test.ts` | PASS | 7 / 7 | 8.20s |
| `unit` | `tests/learning-analytics.test.ts` | PASS | 7 / 7 | 5.18s |
| `unit` | `tests/document-storage-security.test.ts` | PASS | 7 / 7 | 7.17s |
| `unit` | `tests/infra-production-security.test.ts` | PASS | 7 / 7 | 3.11s |
| `api` | `tests/api-routes-integration.test.ts` | PASS | 9 / 9 | 14.93s |
| `e2e` | `tests/e2e-critical-workflows.test.ts` | PASS | 12 / 12 | 10.85s |
| `frontend` | `tests/frontend-audit-verification.test.ts` | PASS | 6 / 6 | 0.93s |
| `frontend` | `tests/frontend-components.test.ts` | PASS | 10 / 10 | 7.31s |
| **TOTAL** | **14 Test Suites** | **PASS** | **111 / 111** | **96.50s** |

---

## 3. Repository & Git Environment Status

- **Workspace Environment:** Managed AI Studio container workspace (`/app/applet`) without an initialized `.git` metadata directory in the container filesystem (`git status` returns `fatal: not a git repository`).
- **Package Manager Lockfile:** `bun.lock` is present; `package-lock.json` is not present.
- **Node / TypeScript Stack:** ESM (`"type": "module"`), React 19, Vite 8, Express 4, Drizzle ORM 0.45 + `pg` 8.23, Firebase Web SDK 13.4 + `firebase-admin` 14.5, `@google/genai` 3.6, Zod 4.6, PDFKit 0.21, KaTeX 0.19.

---

## 4. Documentation vs. Implementation Discrepancies Identified

1. **Migration Directory Path in `docs/TESTING.md`**:
   - `docs/TESTING.md` (Section 2, line 44) references `drizzle/0004` through `drizzle/0009`, whereas actual SQL migration files reside in `migrations/0004_atomic_db_invariants.sql` through `migrations/0009_infra_scheduler_leases.sql`.
2. **Quota Rollover Timezone Description in `docs/TESTING.md`**:
   - `docs/TESTING.md` (Section 4, line 80) states `Algiers (UTC+1) midnight rollover`, whereas `src/services/aiQuotaService.ts` (`QUOTA_TIMEZONE = 'UTC'`) and `tests/ai-quota.test.ts` enforce deterministic `UTC` midnight (`00:00:00Z`) daily quota windows.
3. **CI Dependency Audit Command in `docs/TESTING.md` vs `.github/workflows/ci.yml`**:
   - `docs/TESTING.md` (Section 7, line 158–162) describes `npm ci` and `npm audit --omit=dev --audit-level=high`, whereas `.github/workflows/ci.yml` executes `npm ci || bun install --frozen-lockfile` and `bun audit --audit-level=critical`.
4. **Baseline `frame-ancestors` in `docs/DEPLOYMENT.md`**:
   - `docs/DEPLOYMENT.md` (Section 1, line 32) documents `CSP_FRAME_ANCESTORS` as overriding the policy when set, whereas `src/lib/envConfig.ts` now unions `baselineFrameAncestors` with `CSP_HEADER_VALUE` and `CSP_FRAME_ANCESTORS` so AI Studio preview framing cannot be accidentally broken by truncated environment overrides.
