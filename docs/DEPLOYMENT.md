# FAHAMNI — Production Deployment Guide (Cloudflare Pages + D1 + R2)

**Status:** Active target architecture. This guide describes how FAHAMNI is built and deployed on Cloudflare Pages Functions with D1 and R2. It reflects the repository as of 2026-12-24.

> **Verification status (read first):** A production Cloudflare deployment has **not** been performed or verified as part of this documentation. `wrangler.toml` still contains placeholders (`database_id`, `APP_URL`, Firebase values, empty `CORS_ALLOWED_ORIGINS`), the D1 SQL files are not yet wired into Wrangler's tracked-migration flow, and not all routes have been ported to Cloudflare (AI generation and PDF streaming/export remain on the Express/PostgreSQL path). Treat this guide as the procedure to reach a verified deployment, not evidence that one exists. Do not represent the deployment as verified until the steps in §9 are completed and checked.

For the current architecture and data model, see [`ARCHITECTURE.md`](ARCHITECTURE.md). For endpoint-level authorization and residual risks, see [`audit/CF_ENDPOINT_SECURITY_MATRIX.md`](audit/CF_ENDPOINT_SECURITY_MATRIX.md).

---

## 1. Configuration model (read before setting values)

Cloudflare Functions do **not** read `.env`. Configuration is supplied through:

- **Bindings** (injected as `context.env`): `DB` (D1) and `DOCUMENTS` (R2). These are declared in `wrangler.toml`, not environment variables.
- **Variables** (`[vars]` in `wrangler.toml`): non-secret settings such as `APP_URL`, `LOG_LEVEL`, `CORS_ALLOWED_ORIGINS`, `GEMINI_MODEL`.
- **Secrets** (`wrangler secret put`): sensitive values such as `GEMINI_API_KEY`, `CHARGILY_API_KEY`, `CHARGILY_WEBHOOK_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `ADMIN_BOOTSTRAP_TOKEN`.

The root `.env` / `.env.example` is the **local Express/PostgreSQL** template (used by `server.ts` and the QA database setup). It is not used by the Cloudflare runtime. See §10.

---

## 2. Prerequisites

- A Cloudflare account with access to Pages, D1, and R2.
- Node.js 20+ / Bun 1.1+ and Wrangler (install via `npm i -g wrangler` or use `npx wrangler`).
- The D1 database and R2 bucket created (or created via Wrangler), and their IDs/names recorded.
- The Firebase project that issues the ID tokens (must match the project the Cloudflare verifier expects, see §5).

---

## 3. Create infrastructure and fill `wrangler.toml`

1. Create the D1 database and note the database ID:
   ```bash
   npx wrangler d1 create fahamni-db
   ```
2. Create the R2 bucket (or use the named bucket):
   ```bash
   npx wrangler r2 bucket create fahamni-documents
   ```
3. Update `wrangler.toml`:
   - `[[d1_databases]] database_id` = the ID from step 1 (currently empty).
   - `[[r2_buckets]] bucket_name` / `preview_bucket_name` = the R2 bucket names.
   - `[vars] APP_URL` = the canonical HTTPS origin (e.g. `https://fahamni.example.com`).
   - `[vars] CORS_ALLOWED_ORIGINS` = comma-separated extra HTTPS origins (empty is allowed; `*` is rejected).
   - `[vars] FIREBASE_PROJECT_ID` / `FIREBASE_API_KEY`: these are placeholders. The Cloudflare RS256 verifier does **not** read them (see §5). Set them only if you also change the code to read them; otherwise leave them consistent with the hardcoded project.
4. Configure `[observability] enabled = true` (already set) for logs/metrics.

---

## 4. Required and optional configuration (Cloudflare)

| Name | Type | Required in production | Purpose / notes |
|------|------|:---:|---|
| `DB` (D1 binding) | binding | yes | Database access as `env.DB`. Declared in `wrangler.toml`. |
| `DOCUMENTS` (R2 binding) | binding | yes | Document object storage as `env.DOCUMENTS`. Declared in `wrangler.toml`. |
| `APP_URL` | var | yes | Canonical HTTPS origin; used for CORS/URLs. Must be HTTPS in production. |
| `CORS_ALLOWED_ORIGINS` | var | recommended | Extra allowed origins. `*` is rejected. |
| `LOG_LEVEL` | var | no | Structured log level (`info` default). |
| `GEMINI_API_KEY` | secret | yes (if AI routes are used) | Server-side Gemini key. Never `VITE_`-prefixed. |
| `GEMINI_MODEL` | var | no | Model override (default in code/`wrangler.toml`). |
| `CHARGILY_API_KEY` | secret | yes (if payments enabled) | Chargily API key. Must pair with `CHARGILY_WEBHOOK_SECRET`. |
| `CHARGILY_WEBHOOK_SECRET` | secret | yes (if payments enabled) | Webhook HMAC secret. Must pair with `CHARGILY_API_KEY`. |
| `CHARGILY_MODE` | var | yes (if payments enabled) | `test` or `live`; key prefix must match mode. |
| `PAYMENT_WEBHOOK_SECRET` | secret | no | Generic webhook-only secret; never enables external checkout. |
| `ADMIN_BOOTSTRAP_EMAIL` / `ADMIN_BOOTSTRAP_TOKEN` | var / secret | one-time | First-admin bootstrap; high-entropy token (≥24 chars). Unset after bootstrap. |
| `FIREBASE_PROJECT_ID`, `FIREBASE_API_KEY` | var | no (Cloudflare) | Placeholders; the Cloudflare verifier uses the hardcoded project `fahamni-app`. See §5. |

Secrets are set with `wrangler secret put <NAME>` (or via Cloudflare secrets management). Do not store secrets in `wrangler.toml`, the repository, or `.env` used by the Cloudflare runtime.

---

## 5. Firebase authentication configuration

- The Cloudflare verifier (`functions/api/_shared.ts`) verifies Firebase ID tokens with **RS256** against Google's public certificates, before trusting claims, and validates `aud`/`iss`/`exp`/`iat`/`auth_time`/`email_verified`. It uses the Firebase project **`fahamni-app`** (hardcoded), and reads the caller's D1 profile for admin/account-state checks where `authenticateRequestWithDb`/`requireAdmin` are used.
- Consequently, the Firebase project that issues tokens must be `fahamni-app` (or the code must be changed to read the project from configuration). The `FIREBASE_PROJECT_ID`/`FIREBASE_API_KEY` entries in `wrangler.toml` are placeholders and are not consumed by the Cloudflare RS256 verifier. `FIREBASE_API_KEY` is not used for RS256 verification.
- The **previous Express** path uses `firebase-admin` with environment-based project/credential configuration and `verifyIdToken(token, true)`. That path is legacy/alternate.
- Client Firebase config lives in `firebase-applet-config.json` (public Web config). The Firebase Web API key is public client configuration; it is not a server secret.

---

## 6. R2 document storage configuration

- Cloudflare Functions use the `DOCUMENTS` R2 binding directly (put/get/delete/list) for document objects. The bucket is configured in `wrangler.toml` (`bucket_name = "fahamni-documents"`, with a preview bucket).
- Upload flow: validate the PDF (magic bytes/size), write the object to R2, then persist `documents` metadata (`r2_key`, `r2_url`, `sha256_checksum`, etc.). If metadata persistence or linking fails, the route deletes the R2 object to avoid orphaned/misleading state. Reconciliation (`POST /api/admin/documents/reconcile`, with dry-run and an explicit confirmed action) compares R2 objects against metadata.
- The **previous runtime** can use confined POSIX storage (`single_replica_local`/`shared_posix`) or S3-compatible storage via `DOCUMENT_STORAGE_MODE=s3` and `S3_BUCKET`/endpoint credentials in `src/services/documentStorage.ts` / `src/db/documents.ts`. Those are not the Cloudflare R2 path and are retained for the legacy/alternate runtime.

---

## 7. D1 migration procedure (actual)

> Important: `npm run verify:migrations` verifies the **PostgreSQL** migration set (`migrations/0001-0014*.sql`) on a fresh isolated PostgreSQL database via `scripts/migrate.ts`. It does **not** execute or validate `migrations/d1/*.sql`. The D1 SQL files are plain SQL and are not yet configured as Wrangler-tracked migrations (no `migrations_dir`, no `_d1_migrations` bookkeeping). Apply them explicitly, in order, and verify as described below.

### 7.1 Pre-flight (PostgreSQL verifier — not D1)
```bash
npm run verify:migrations
```
This confirms the PostgreSQL migration stack applies cleanly on a fresh database. It is a useful regression gate but is not a D1 check.

### 7.2 Apply D1 SQL migrations (current procedure)
Apply each file in numeric order to the target database (remote for production, `--local` for local development):
```bash
npx wrangler d1 execute fahamni-db --remote --file=./migrations/d1/0001_base_schema_tables.sql
npx wrangler d1 execute fahamni-db --remote --file=./migrations/d1/0002_documents_exams.sql
npx wrangler d1 execute fahamni-db --remote --file=./migrations/d1/0003_courses_lessons_exercises_quizzes.sql
npx wrangler d1 execute fahamni-db --remote --file=./migrations/d1/0004_ai_tutor_persistence.sql
npx wrangler d1 execute fahamni-db --remote --file=./migrations/d1/0005_subscriptions_payments.sql
npx wrangler d1 execute fahamni-db --remote --file=./migrations/d1/0006_quotas_notifications_audit_scheduler.sql
```
(For local development, replace `--remote` with `--local` and target the local D1 instance.)

### 7.3 Tracked-migrations gap and recommended setup
Wrangler normally tracks applied D1 migrations in a `_d1_migrations` table and expects files under a configured directory (default `migrations/<database_name>/`). The current files live in `migrations/d1/` and are not registered there. To adopt tracked migrations:
1. Place the six files in the directory Wrangler expects for `fahamni-db` (e.g., `migrations/fahamni-db/`) and/or set `migrations_dir` in the `[[d1_databases]]` entry.
2. Use `npx wrangler d1 migrations apply fahamni-db --remote` (and `--local` for development).
3. Add/keep a verification step that actually executes `migrations/d1/*.sql` against SQLite/D1 (currently absent — `verify:migrations` is PostgreSQL-only). Until that exists, treat the manual `d1 execute` procedure as the source of truth and re-run it after any schema change.

### 7.4 Rollback and repair
- Migrations are forward-only. Column drops/table drops are prohibited in normal migrations to avoid data loss; deprecate first, remove in a later major version.
- If a migration fails mid-application, correct the SQL and re-apply after ensuring the partial state is understood; take a backup/export before destructive operations. D1 does not provide the same multi-statement transactional guarantees as a relational server for every DDL combination, so test on a copy first.

---

## 8. Payment-provider secret provisioning (Chargily Pay V2)

- The Cloudflare webhook (`functions/api/payments/webhook.ts`) delegates verification to `verifyAndParsePaymentWebhook` in `src/services/paymentGateway.ts`, which reads `context.env`. Required/optional names: `CHARGILY_API_KEY`, `CHARGILY_WEBHOOK_SECRET`, and optionally `PAYMENT_WEBHOOK_SECRET` (webhook-only; it must not enable external checkout).
- Provisioning (as Cloudflare secrets):
  ```bash
  npx wrangler secret put CHARGILY_API_KEY
  npx wrangler secret put CHARGILY_WEBHOOK_SECRET
  # optional, webhook-only:
  npx wrangler secret put PAYMENT_WEBHOOK_SECRET
  ```
- Rules:
  - If any Chargily variable is configured, `CHARGILY_MODE` must be exactly `test` or `live`, and both `CHARGILY_API_KEY` and `CHARGILY_WEBHOOK_SECRET` are mandatory.
  - `CHARGILY_MODE=test` must not use a live-prefixed API key; `live` must not use a test-prefixed key.
  - `PAYMENT_WEBHOOK_SECRET` alone must not enable checkout creation.
  - Keep the HMAC tolerance/window configured consistently with the provider (the webhook supports a tolerance; `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` is used by the legacy path — confirm the Cloudflare verifier's tolerance source before relying on it).
- Test in a non-production environment with a test-mode key and a signed webhook before enabling live payments. Verify that duplicate deliveries are idempotent and that failed/cancelled events cannot overwrite a completed payment.

---

## 9. Environment separation and release requirements

- **Development (local Express/PostgreSQL):** use `.env` (see `.env.example`) with `SQL_*`, `APP_URL`, `NODE_ENV=development`, and `npm run dev` / `npm start` (runs `server.ts`). Use local defaults only; never production secrets.
- **Development (local Cloudflare):** use `npx wrangler pages dev` with bindings and `.dev.vars` (or `wrangler secret put --local`). Do not reuse production secrets locally.
- **Test (QA):** the automated suite provisions an isolated **PostgreSQL** `fahamni_test` database via Docker Compose (name must end in `_test`) and runs unit/API/E2E/frontend suites; Cloudflare-specific tests use mocked D1/R2. See `TESTING.md`.
- **Production:** Cloudflare Pages with the D1 and R2 bindings, production secrets via `wrangler secret put`, production `APP_URL`/CORS, and D1 migrations applied (§7). 

Release requirements / gates:
1. Fill all `wrangler.toml` placeholders (`database_id`, `APP_URL`, intended Firebase/CORS values) and create/confirm secrets.
2. Apply D1 migrations in order (§7) to a backup-safe target; verify schema.
3. Run the local gates: `npm run ci` (lint, build, PostgreSQL migration verification, secret scan, bundle budget, dependency audit, QA suite with coverage, browser E2E). Note that `verify:migrations` is PostgreSQL-only.
4. Deploy as a **Cloudflare Pages** project, not a Workers script:
   - For a Git-connected Pages project, set the build command to `npm run build` and the output directory to `dist`. Pages discovers the root `functions/` directory automatically.
   - For a manual deploy, run `npm run build` followed by `npx wrangler pages deploy dist --project-name fahamni` from the repository root.

   Do not use `npx wrangler deploy`; that command deploys a Workers script and expects a Worker entry point or Workers static-assets configuration.
5. Smoke-test: `GET /api/health` returns 200; exercise authentication, a read-only authenticated route, and (if enabled) a payment webhook in a safe mode.
6. Confirm R2 writes/reads and reconciliation behave as expected; confirm logs are observable.

The repository CI includes a deploy gate that requires build + QA success, but the actual Cloudflare deploy (credentials, project, promotion) is an external platform operation and is not performed by the scripts here. A deployment is not verified until steps 1–6 are completed and observed.

---

## 10. Command reference (package.json vs external platform commands)

Every command referenced by the docs is either a `package.json` script or an explicit external/platform command.

### package.json scripts
| Command | Purpose |
|---------|---------|
| `npm run dev` / `npm start` | Run the local Express/PostgreSQL dev server (`tsx server.ts`). |
| `npm run build` | Vite production build (frontend → `dist`). |
| `npm run build:e2e` | Build the dedicated E2E bundle (`dist-e2e`). |
| `npm run preview` | Vite preview server. |
| `npm run clean` | Remove `dist`/`server.js` artifacts. |
| `npm run lint` | TypeScript typecheck (`tsc --noEmit`). |
| `npm run db:migrate` | Run PostgreSQL migrations (`scripts/migrate.ts`). |
| `npm run db:setup` | Migrate + ingest BAC data (PostgreSQL path). |
| `npm run verify:migrations` | Verify PostgreSQL migrations on a fresh DB (not D1). |
| `npm run verify:secrets` | Scan `dist/` for leaked server secrets. |
| `npm run verify:bundle-budget` | Enforce bundle size budgets. |
| `npm run audit:deps` | Dependency audit gate (bun audit, fallback npm audit). |
| `npm run audit:deps:raw` | Raw `bun audit`. |
| `npm test` / `test:unit` / `test:api` / `test:e2e` / `test:frontend` / `test:coverage` | QA runner (all/unit/api/e2e/frontend/coverage). |
| `npm run test:db:start` / `test:db:stop` | Start/stop the PostgreSQL test container (`docker-compose.test.yml`). |
| `npm run test:browser` / `test:browser:install` | Playwright browser E2E / install Chromium. |
| `npm run scrape:bac` / `ingest:bac` / `sync:drive` / `upload:drive` | Data ingestion/sync scripts. |
| `npm run ci` | Full local CI gate (lint → build → verify migrations → secrets → bundle budget → audit → tests with coverage → browser E2E). |

### External platform / tool commands (not package.json scripts)
- Cloudflare/Wrangler: `npx wrangler pages dev`, `npx wrangler pages deploy`, `npx wrangler d1 create`, `npx wrangler d1 execute`, `npx wrangler d1 migrations apply`, `npx wrangler secret put`, `npx wrangler r2 bucket create`.
- Docker: `docker compose -f docker-compose.test.yml up/down` (also used by `test:db:start`/`test:db:stop`).
- Local PostgreSQL (when not using Docker): `docker run ... postgres:16-alpine` (as suggested by `scripts/qa-db-setup.ts`), `sudo service postgresql start`, or `brew services start postgresql@16`.
- Direct test-file runs: `npx tsx tests/<file>.test.ts` (with `SQL_DB_NAME=fahamni_test` for PostgreSQL-backed tests).
- Dependency installs: `bun install --frozen-lockfile` or `npm install` (package managers, not scripts).
- Browser binaries: `playwright install --with-deps chromium` (also `test:browser:install`).

---

## 11. Operations, observability, and residual notes

- **Health:** Cloudflare exposes `GET/HEAD /api/health` (liveness, no auth). `/api/ready` is an Express/legacy route and is not part of the Cloudflare Functions; do not use it as the Cloudflare readiness probe.
- **Cron/scheduled jobs:** no Cloudflare Cron Trigger or scheduled handler is configured in the current `wrangler.toml`/`functions`. `SCHEDULER_ENABLED` and DB advisory-lock scheduling are Express/legacy concepts. If scheduled jobs are required, add a Cron Trigger and a scheduled handler deliberately.
- **Security headers:** CORS/origin handling is in `functions/_middleware.ts`. CSP/HSTS/frame-ancestors and related headers are expected at the Cloudflare edge/deployment layer; they are not set by the Functions middleware (documented residual risk). Confirm headers at the edge for production.
- **Residual risks** (see the endpoint matrix): deactivation/revocation not enforced on every route that uses JWT-only `authenticateRequest()`; `/api/exams` and `/api/exams/:slug` content/publication behavior; list endpoints without pagination; `admin/users/:uid` writing a non-existent `planTier` column (pre-existing bug to correct); no in-function rate limiting. These are tracked, not implied fixed.

---

## 12. Historical vs current

This guide describes the Cloudflare active target. Older deployment notes that describe Express/PostgreSQL/Cloud SQL/Vercel (for example `docs/audit/PRODUCTION_READINESS.md`, `docs/audit/DEPLOYMENT_CONFIGURATION_AUDIT.md`, and the architecture documents listed in `ARCHITECTURE.md`) are historical. The PostgreSQL-only migration verification and the Express dev server are current for those paths, but they are not the Cloudflare production procedure.