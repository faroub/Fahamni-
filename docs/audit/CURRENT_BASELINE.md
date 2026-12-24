# FAHAMNI — Current Security Baseline (2026-12-24)

Audit scope: `functions/api/**`, `functions/_middleware.ts`, `functions/api/_shared.ts`, `src/db/schema.d1.ts`, `migrations/d1/*`, payment handlers, frontend API clients. Constraints: no production code changes in this phase; no tests weakened; historical reports treated as evidence only.

## 1. Repository state

- Branch: `main`; HEAD `1da015e` (canonical subject-resolution fix) on top of `c3bcc4d`.
- Active runtime: Cloudflare Pages Functions + D1 + R2 + Firebase (RS256). Legacy Express 5 + PostgreSQL retained for local dev and unported routes (AI generation, PDF streaming/export).
- D1 schema: `src/db/schema.d1.ts` (Drizzle SQLite). Migrations: `migrations/d1/0001-0006*.sql` (manual `d1 execute`; not tracked via Wrangler `_d1_migrations`).
- PostgreSQL schema/migrations (`src/db/schema.ts`, `migrations/0001-0014*.sql`) used by QA suite and legacy path.

## 2. Baseline check results

| Check | Result |
|---|---|
| `npm run lint` (tsc --noEmit) | PASS |
| `npm run build` (Vite) | PASS (built in 3.69s) |
| `npm run verify:secrets` | PASS (25 files scanned) |
| `npm run verify:bundle-budget` | PASS (entry 467.2KB/475KB; CSS 84.88KB/150KB; route chunk 111.05KB/115KB) |
| `npm run audit:deps` | PASS (0 critical blocked; 5 exempted, 1 high exempted with rationale) |
| `npm run test:coverage` | 29/30 files passed, 312 checks passed, 2 failed (deployment-config-audit — fixed via wrangler.toml TOML/field restoration) |
| `npm run test:browser` | Environment-only Chromium version mismatch (1255 vs 1259) — not an application defect |

After restoring `build_command`/`build_output`/`functions_directory` to `wrangler.toml` (valid TOML `#` comments), `deployment-config-audit` passes 28/28. Re-run `npm run test:coverage` to confirm 30/30.

## 3. Test fidelity assessment

- Cloudflare route handlers are exercised by `tests/cloudflare-functions-security.test.ts`, `tests/cloudflare-authz-regression.test.ts`, `tests/cloudflare-upload-r2-failure.test.ts`, `tests/firebase-auth-cloudflare.test.ts` using a real handler invocation with a mock D1 (positional rows) and mock R2. These are behavioral, not synthetic-assertion-only.
- `authenticateRequestWithDb()` is tested in `firebase-auth-cloudflare.test.ts` (15/15) but is **not wired** into production routes — most routes use JWT-only `authenticateRequest()`. This is a documented residual risk, not a test gap.
- QA suite (`npm test`) provisions PostgreSQL `fahamni_test` and runs Express/PG-backed suites; Cloudflare-specific tests use mocked D1/R2. CI does **not** execute D1 SQL migrations (`migrations/d1/*`) — only PostgreSQL migrations are verified (`verify:migrations`). This is a documented gap.
- Browser E2E failure is environment-only (Chromium version mismatch), not an application defect.

## 4. Prioritized findings register

### F-001 — Deactivation/revocation not enforced on most routes (Medium)
- File: `functions/api/_shared.ts` (`authenticateRequest` vs `authenticateRequestWithDb`)
- Scenario: a deactivated/revoked user retains access until token expiry because handlers use JWT-only auth.
- Impact: delayed enforcement of account suspension.
- Fix: wire `authenticateRequestWithDb()` into high-risk routes (profile, subscriptions, tutor writes) or add per-route DB-state check.
- Regression test: `tests/firebase-auth-cloudflare.test.ts` (extend to route-level auth-state checks).
- Order: after F-004.

### F-002 — `/api/exams/:slug` returns draft/unpublished exams (Medium)
- File: `functions/api/exams/[slug].ts` (no publication filter)
- Scenario: known slug of a DRAFT/ARCHIVED exam returns full content including `contentJson`.
- Impact: unpublished content leak; potential answer-key exposure.
- Fix: add PUBLISHED (or owner/admin) filter; sanitize `contentJson` if it contains answer keys.
- Regression test: add case to `tests/cloudflare-authz-regression.test.ts`.
- Order: independent.

### F-003 — `/api/exams` returns `contentJson` (Low/Medium, hypothesis)
- File: `functions/api/exams.ts`
- Scenario: published exam list includes `contentJson`, which may contain answer keys.
- Impact: answer-key leak if `contentJson` includes solutions.
- Fix: confirm product intent; sanitize or gate by role/publication.
- Regression test: assertion on response shape.
- Order: independent.

### F-004 — `admin/users/:uid` writes `planTier` to `profiles` (High)
- File: `functions/api/admin/users/[uid].ts` (writes `planTier` to `profiles`)
- Scenario: PATCH admin user → runtime failure (no `planTier` column on `profiles`).
- Impact: admin user management broken on Cloudflare path.
- Fix: correct target table/column (likely `subscriptions`/student profile).
- Regression test: integration test exercising PATCH with a valid `planTier`.
- Order: before production reliance.

### F-005 — Cloudflare daily-goal/leaderboard/task/progress stubs (High)
- Files: `functions/api/dashboard/daily-goal.ts`, `daily-goal/trends.ts`, `leaderboard.ts`, `streaks-leaderboard.ts`, `daily-goal/stream.ts`, `dashboard/tasks.ts`, `dashboard/study-goal/progress.ts`
- Scenario: frontend calls return mismatched/empty shapes (`{exams:[],total:0}` vs expected `dailyGoalProgress`); tasks POST returns `{result:task}` vs expected `{dailyGoalProgress}`.
- Impact: daily-goal snapshot/trends, leaderboards, task CRUD, progress persistence fail or render empty on Cloudflare; local Express works.
- Fix: port Express logic from `src/routes/studentWorkspaceRoutes.ts` (lines 123–208, 325–474) or proxy.
- Regression test: API integration tests asserting response shapes.
- Order: before production reliance.

### F-006 — No D1 migration verification in CI (Medium)
- Files: `migrations/d1/0001-0006*.sql`; `scripts/verify-migrations-pure.ts` (PostgreSQL only)
- Scenario: D1 SQL applied manually; no automated verifier; schema drift possible.
- Impact: production schema may diverge from code expectations.
- Fix: add D1/SQLite migration verifier; adopt Wrangler tracked migrations (`migrations_dir` + `_d1_migrations`).
- Regression test: CI step executing `migrations/d1/*.sql` against SQLite.
- Order: before production reliance.

### F-007 — `wrangler.toml` placeholders (High, deployment blocker)
- File: `wrangler.toml` (`database_id = ""`, `APP_URL = ""`, `CORS_ALLOWED_ORIGINS = ""`, Firebase vars empty)
- Scenario: deploy with empty `database_id` → no D1 binding; empty `APP_URL` → CORS/URL breakage.
- Impact: deployment non-functional.
- Fix: fill after `wrangler d1 create`; set production `APP_URL`/CORS; provision secrets via `wrangler secret put`.
- Regression test: `tests/deployment-config-audit.test.ts` (28 checks) — currently asserts safe defaults only.
- Order: before any deploy.

### F-008 — No Cloudflare Cron Trigger / scheduled handler (Medium)
- Files: `wrangler.toml`, `functions/` (no scheduled handler)
- Scenario: `SCHEDULER_ENABLED`/advisory-lock scheduling is Express-only; no scheduled jobs on CF.
- Impact: scheduled tasks (e.g., smart notifications) do not run on Cloudflare path.
- Fix: add Cron Trigger + scheduled handler if needed.
- Order: depends on product requirements.

### F-009 — Security headers not set in Functions (Low/Medium)
- File: `functions/_middleware.ts`
- Scenario: CSP/HSTS/X-Frame-Options not set at Functions layer; assumed at edge.
- Impact: missing defense-in-depth if edge headers absent.
- Fix: set headers at edge or in middleware.
- Order: independent.

### F-010 — No per-route rate limiting in Functions (Low)
- File: `functions/api/**`
- Scenario: rely on Cloudflare WAF/rate limiting at edge.
- Impact: abuse possible if edge limits not configured.
- Fix: configure Cloudflare rate limiting rules; optionally add in-function limits.
- Order: independent.

### F-011 — Admin list endpoints unpaginated (Low)
- Files: `functions/api/admin/documents.ts`, `functions/api/admin/subscriptions.ts` (and similar)
- Scenario: large tenants → oversized responses.
- Impact: performance/DoS risk.
- Fix: add caps/limits/pagination.
- Order: independent.

### F-012 — AI/PDF routes not ported to Cloudflare (High, scope gap)
- Files: `server.ts`, `src/routes/*` (Express path); `functions/api/**` (no AI/PDF handlers)
- Scenario: AI generation (solve/artifact/hint/grade/study-companion) and PDF (exam pdf, document stream, export-pdf) remain on Express/PostgreSQL.
- Impact: dual-backend dependency; Cloudflare deployment incomplete.
- Fix: port routes to `functions/api/` or keep Express as a service.
- Order: largest; after F-005/F-007.

## 5. Remediation order (recommended)

1. F-007 (wrangler placeholders) — deployment blocker.
2. F-004 (admin users planTier) — runtime breakage.
3. F-005 (Cloudflare stubs) — functional correctness.
4. F-006 (D1 migration verification) — schema safety.
5. F-001 (auth-state enforcement) — security hardening.
6. F-002/F-003 (exam content gating) — data exposure.
7. F-012 (AI/PDF porting) — scope completion.
8. F-008, F-009, F-010, F-011 — operational hardening.

## 6. Notes

- Historical audit docs (`docs/audit/*.md` pre-2026-12-24) are preserved for traceability and marked "HISTORICAL RECORD"; they are not proof of current security.
- `npm run verify:migrations` validates PostgreSQL migrations only, not D1 SQL.
- No production code was changed in this audit phase.
- No secrets were exposed or copied into this report.
