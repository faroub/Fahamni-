# FAHAMNI — Production Deployment Readiness Checklist (Cloudflare Pages)

## Pre-deployment validation (no secrets, no production mutation)
- [ ] `npm run lint` passes (tsc --noEmit)
- [ ] `npm run build` passes; `dist/` generated
- [ ] `npm run verify:secrets` passes (no secrets in dist)
- [ ] `npm run verify:bundle-budget` passes
- [ ] `npm run audit:deps` passes
- [ ] `npm run test:coverage` passes (30/30 files, 0 failures)
- [ ] `tests/deployment-config-audit.test.ts` passes (28 checks)

## Infrastructure provisioning
- [ ] D1 database created: `npx wrangler d1 create fahamni-db` → record `database_id`
- [ ] R2 bucket created: `npx wrangler r2 bucket create fahamni-documents` (and preview bucket)
- [ ] Fill `wrangler.toml`: `database_id`, `APP_URL` (HTTPS), `CORS_ALLOWED_ORIGINS`
- [ ] `CHARGILY_MODE` set to `test` initially; switch to `live` only after test verification
- [ ] `DOCUMENT_STORAGE_MODE = "r2"`

## Secrets (via `wrangler secret put`, never in wrangler.toml)
- [ ] `GEMINI_API_KEY`
- [ ] `CHARGILY_API_KEY`, `CHARGILY_WEBHOOK_SECRET`
- [ ] `PAYMENT_WEBHOOK_SECRET` (optional, webhook-only)
- [ ] `ADMIN_BOOTSTRAP_TOKEN` (one-time, ≥24 chars; unset after bootstrap)

## D1 migrations
- [ ] Apply `migrations/d1/0001-0006*.sql` in order via `wrangler d1 execute --remote`
- [ ] Verify schema (table/column counts match `src/db/schema.d1.ts`)
- [ ] Do NOT run production migrations during PR checks

## Deployment
- [ ] Build command: `npm run build`; output: `dist`; functions: `functions`
- [ ] Deploy: `npx wrangler pages deploy dist` (or Pages Git integration)
- [ ] Smoke test: `GET /api/health` → 200
- [ ] Smoke test: authenticated read route, admin route (403 for non-admin)
- [ ] Smoke test: R2 upload/download via `/api/admin/exams/:examId/upload-pdf`
- [ ] Smoke test: payment webhook with test-mode signed payload (idempotent replay)

## Observability
- [ ] `[observability] enabled = true` (already set)
- [ ] Cloudflare analytics/logs accessible
- [ ] Error monitoring configured (Sentry or equivalent) — optional

## Rollback
- [ ] Previous deployment retained in Cloudflare Pages (automatic versioning)
- [ ] Rollback via Cloudflare dashboard: Deployments → previous → "Rollback"
- [ ] Database rollback: migrations are forward-only; restore from D1 export/backup before destructive changes
- [ ] Document rollback decision and timestamp

## Environment separation
- Development (Express/PG): `.env` with `SQL_*`, `npm run dev`
- Development (CF local): `wrangler pages dev` with `.dev.vars`
- Test (QA): PostgreSQL `fahamni_test` via Docker; Cloudflare tests use mocked D1/R2
- Production: Cloudflare Pages + D1 + R2 + secrets via wrangler

## Validation script
- Run `npm run test:unit` includes `tests/deployment-config-audit.test.ts` (28 checks).
- No separate production validation script needed; CI covers non-secret config.

## Status
NO-GO until: `database_id` filled, `APP_URL` set, secrets provisioned, D1 migrations applied and verified, smoke tests passed.
