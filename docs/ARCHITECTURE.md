# FAHAMNI — Authoritative Architecture (Current)

**Status:** Active architecture as of 2026-12-24.
**Scope:** This is the single source of truth for how FAHAMNI is built and operated today. It describes the Cloudflare Pages + D1 + R2 + Firebase implementation. Supersedes any contradictory stack claims in older notes.

> **Historical records preserved:** Several documents under `docs/audit/` and `docs/security-audit/` (for example `ARCHITECTURE.md`, `ARCHITECTURE_REVIEW.md`, `DATABASE_INVENTORY.md`, `PRODUCTION_READINESS.md`, `FINDINGS.md`, `INDEPENDENT_FINAL_AUDIT.md`, `PHASE01_AUDIT_FINDINGS.md`) describe the **previous Express + PostgreSQL (Cloud SQL) + Vercel** implementation. They are retained as historical audit evidence and are clearly marked as such. Do not use them as current operational guidance. See "Historical records" at the end of this document.

---

## 1. Executive summary

FAHAMNI is a bilingual/trilingual (Arabic, French, English) AI-powered learning and exam-preparation platform for Algerian BEM, BAC, and University (LMD) students. The active runtime is a **Cloudflare Pages** application:

- **Frontend:** React 19 + TypeScript + Vite 6 (built with Vite, served as static assets).
- **Backend:** Cloudflare Pages Functions under `functions/api/**` (Edge runtime).
- **Database:** Cloudflare D1 (SQLite), accessed through Drizzle ORM's D1 driver (`drizzle-orm/d1`).
- **Object storage:** Cloudflare R2 for PDFs and documents, bound as `DOCUMENTS`.
- **Authentication:** Firebase Authentication; ID tokens are verified server-side with RS256 against Google's public certificates.
- **AI:** Google Gemini (`@google/genai`), invoked server-side with a per-user/per-IP quota and security controls.
- **Payments:** Chargily Pay V2, settled exclusively through verified raw-body webhooks.

The repository also retains a **previous/alternate Express + PostgreSQL + Vercel** implementation (`server.ts`, `src/db/schema.ts`, `migrations/0001-0014*.sql`, `api/index.ts`, `vercel.json`). It remains in the tree for routes not yet ported to Cloudflare and for local development, and is **not** the active production target described here.

---

## 2. System context diagram

```text
┌───────────────────────────────┐
│ Browser (React 19 + Vite 6)   │  Firebase Auth (Google / Email)
│  SPA, trilingual RTL/LTR      │  Firebase ID token (Bearer)
└───────────────┬───────────────┘
                │ HTTPS + Bearer Firebase ID token
                │ X-Correlation-Id, Idempotency-Key
                v
┌────────────────────────────────────────────────────────────┐
│ Cloudflare Pages                                           │
│  functions/api/**  (Pages Functions, Edge runtime)         │
│  - _shared.ts: D1 db factory, RS256 JWT verification,      │
│    response helpers, authenticateRequest(WithDb),          │
│    requireAdmin                                           │
│  - _middleware.ts: CORS allowlist, security headers        │
│  - route handlers: exams, practice, tutor, subscriptions,  │
│    payments/webhook, admin/*, me, dashboard, learning,     │
│    notifications, telemetry, catalog, achievements         │
└───┬──────────────────┬──────────────────┬──────────────────┘
    │ D1 (SQL)         │ R2 (objects)      │ outbound HTTPS
    v                  v                  v
┌──────────────┐  ┌──────────────┐  ┌──────────────────────────┐
│ Cloudflare   │  │ Cloudflare   │  │ Google Gemini API        │
│ D1           │  │ R2           │  │ Chargily Pay V2 (webhook)│
│ (Drizzle)    │  │ DOCUMENTS    │  │ Firebase (auth)          │
└──────────────┘  └──────────────┘  └──────────────────────────┘
```

---

## 3. Technology map

| Layer | Technology | Key locations |
|-------|-----------|---------------|
| Frontend | React 19, TypeScript, Vite 6, Tailwind CSS 4, KaTeX, pdf.js | `src/`, `vite.config.ts` |
| Edge runtime | Cloudflare Pages Functions | `functions/api/**`, `functions/_middleware.ts` |
| Database | Cloudflare D1 (SQLite) via Drizzle ORM | `src/db/schema.d1.ts`, `src/db/d1.ts`, `functions/api/_shared.ts` |
| Object storage | Cloudflare R2 (binding `DOCUMENTS`) | `functions/api/**` (direct R2 binding) |
| Auth | Firebase Authentication (RS256 JWT verification) | `functions/api/_shared.ts` |
| AI | Google Gemini (`@google/genai`) | server-side route handlers / shared services |
| Payments | Chargily Pay V2 (HMAC raw-body webhooks) | `functions/api/payments/webhook.ts`, `src/services/paymentGateway.ts` |
| Migrations (D1) | Plain forward-only SQL | `migrations/d1/0001-0006.sql` |
| Previous runtime | Express 5 + PostgreSQL 16 + Vercel | `server.ts`, `src/db/schema.ts`, `migrations/0001-0014*.sql`, `api/index.ts`, `vercel.json` |

---

## 4. Cloudflare Pages Functions

- Entry points: `functions/api/**` export `onRequestGet/Post/Put/Patch/Delete` (and `_middleware.ts` for cross-cutting CORS/headers).
- DB access: `createD1Db(context.env)` returns a Drizzle instance bound to the `DB` D1 binding.
- R2 access: routes use the `DOCUMENTS` R2 binding directly (e.g., `env.DOCUMENTS.put/get/delete`).
- Auth helpers: `authenticateRequest(request)` (JWT only) and `authenticateRequestWithDb(request, env)` (JWT + D1 account state). `requireAdmin(context, token)` loads the caller's D1 profile and requires `role === 'ADMIN'` and active account.
- Validation: per-route Zod schemas, size caps, PDF magic-byte/round-trip checks, and numeric/enum validation.

Current CF route areas (non-exhaustive): `me`, `catalog/taxonomy`, `exams` (including `custom-upload`), `practice`, `tutor`, `subscriptions`, `payments/webhook`, `admin/*`, `dashboard/*`, `learning/*`, `notifications*`, `progress/analytics`, `telemetry/performance`, `achievements`, `health`.

> Endpoint-level authorization details and residual risks are documented in `docs/audit/CF_ENDPOINT_SECURITY_MATRIX.md` (current, 2026-12-24).

**Not yet ported to Cloudflare (remain on the Express/PostgreSQL path):** AI generation routes (solve, artifact, hint, grade, study-companion) and PDF streaming/export routes. These are not part of the active Cloudflare route surface.

---

## 5. Data layer

### 5.1 D1 schema (active)
- Source of truth: `src/db/schema.d1.ts` (Drizzle SQLite schema, D1-compatible).
- Access: Drizzle D1 session via `createD1Db`.
- Migrations: forward-only SQL in `migrations/d1/0001-0006.sql`.
- The D1 schema and the PostgreSQL schema (`src/db/schema.ts`) are separate definitions; they are not interchangeable. Do not assume a Postgres migration applies to D1 or vice versa.

### 5.2 Document metadata and R2
- `documents` records carry `storage_key`, `r2_key`, `r2_url`, `sha256_checksum`, `originalFilename`, `mimeType`, `sizeBytes`, `visibility`, `uploadedByUid`, and idempotency metadata.
- R2 objects are written first; database metadata is written only after a successful object put, and failures clean up the object (see the upload route's compensating actions).
- Orphan reconciliation (`POST /api/admin/documents/reconcile`) compares R2 objects against `documents` metadata and supports dry-run and an explicit confirmed action. It never mutates on dry-run.

### 5.3 Previous PostgreSQL data layer (legacy/alternate)
- `src/db/schema.ts` (Drizzle + `pg`), `src/db/index.ts` (`pg.Pool`), and `migrations/0001-0014*.sql` describe the previous implementation. It is used by the local Express dev server and by the QA database setup. It is not the active Cloudflare data layer.

---

## 6. Authentication and authorization (active)

- Firebase ID tokens are verified with **RS256** before claims are trusted; `payload.uid` (and `sub`) is used, with `aud`, `iss`, `exp`, `iat`, `auth_time`, and `email_verified` validated. Public keys are cached with a stale-cache fallback during key outages.
- The Cloudflare verifier uses the Firebase project **`fahamni-15909`** (baked into `functions/api/_shared.ts`). `FIREBASE_PROJECT_ID` / `FIREBASE_API_KEY` in `wrangler.toml` are aligned with that project but are not read by the Cloudflare RS256 verifier (the legacy Express path uses Firebase Admin SDK with environment configuration).
- `authenticateRequestWithDb()` additionally enforces account `isActive` and `tokensRevokedAt` versus token `iat` where used. Many routes still use `authenticateRequest()` (JWT only) — a documented residual risk (see the endpoint matrix).
- Authorization is enforced server-side. Admin routes use `requireAdmin()` (D1-verified), not unverified token claims.
- The legacy Express path uses `firebase-admin` with `verifyIdToken(token, true)` and PostgreSQL account sync.

---

## 7. Payments, AI, and document flows (active highlights)

- **Payments:** `POST /api/payments/webhook` verifies the Chargily HMAC signature over the raw body, records the event idempotently (`payment_webhook_events`), and settles a `PENDING` payment to `COMPLETED` in a transaction with a conditional state transition, an audit entry, and the event update. Failed/cancelled events cannot overwrite `COMPLETED`; duplicate deliveries are idempotent. Transaction failures return a server error rather than reporting success. Subscription plan changes/top-ups create an intended payment and require settlement.
- **AI:** quota reservation/commit/release, per-user and per-IP rate limits, prompt-injection safeguards, attachment validation, and output validation are enforced server-side. (AI *route handlers* are not yet ported to Cloudflare; the shared security/quota services remain available.)
- **Documents:** upload validates PDF signatures/size, writes to R2, then persists metadata with checksums; RBAC (`PUBLIC`/`AUTHENTICATED`/`PRIVATE`) is enforced on access; reconciliation handles orphans. The legacy filesystem/S3 adapter (`src/services/documentStorage.ts`, `src/db/documents.ts`) supports `single_replica_local`/`shared_posix`/`s3` for the previous runtime.

---

## 8. Configuration model

- **Cloudflare (active):** configuration is supplied via `wrangler.toml` (`[vars]`, bindings `DB` and `DOCUMENTS`) and secrets via `wrangler secret put`. Secrets are never committed. `.env` is **not** read by Cloudflare Functions.
- **Local Express/PostgreSQL (legacy/alternate):** `.env` / `.env.example` supplies `SQL_*`, `APP_URL`, `GEMINI_API_KEY`, payment secrets, etc. `server.ts` reads these via `dotenv`.
- **Local Cloudflare development:** use `wrangler` local dev with bindings and `.dev.vars` (or `wrangler secret put --local`), not the Express `.env`.

See `docs/DEPLOYMENT.md` for the authoritative environment, secrets, and release procedure, and `.env.example` for the legacy template plus Cloudflare guidance.

---

## 9. Testing architecture (summary)

- The automated QA suite (`scripts/run-qa-suite.ts`) provisions an isolated **PostgreSQL** test database (`fahamni_test`, enforced to end in `_test`) via Docker Compose and applies PostgreSQL migrations/seed data. Cloudflare-specific unit tests use mocked D1/R2 fixtures (no real D1).
- `npm run verify:migrations` verifies the **PostgreSQL** migration set on a fresh database. The D1 SQL files are applied to D1 manually (see `docs/DEPLOYMENT.md`) and are not covered by that script.
- Browser E2E uses Playwright against a locally served Pages Functions build.
- Full details: `docs/TESTING.md`.

---

## 10. Deployment model (summary)

- Target: Cloudflare Pages (frontend `dist` + `functions/api`), D1 database, R2 bucket.
- Secrets: Cloudflare secrets (`wrangler secret put`), not `.env`.
- Configuration placeholders in `wrangler.toml` (e.g., `database_id`, `APP_URL`, Firebase placeholders, empty CORS allowlist) must be filled before deployment; the deployment is **not** represented as verified here.
- Full procedure, commands, and release checks: `docs/DEPLOYMENT.md`.

---

## 11. Historical records (preserved, not current)

The following are historical audit records describing the previous Express + PostgreSQL (Cloud SQL) + Vercel implementation. They are retained for traceability and must not be used as current operational guidance:

- `docs/audit/ARCHITECTURE.md`
- `docs/audit/DATABASE_INVENTORY.md`
- `docs/audit/FINDINGS.md`
- `docs/audit/INDEPENDENT_FINAL_AUDIT.md`
- `docs/audit/PHASE01_AUDIT_FINDINGS.md`
- `docs/audit/PRODUCTION_READINESS.md`
- `docs/security-audit/ARCHITECTURE_REVIEW.md`

Other dated audit/reports under `docs/audit/` and `docs/security-audit/` (for example `FINAL_SECURITY_REPORT.md`, `FINAL_QA_REPORT.md`, `FINANCIAL_INTEGRITY_REPORT.md`, `SECURITY_FINDINGS.md`, `REMEDIATION_TRACKER.md`, `RELEASE_READINESS.md`, `TEST_COVERAGE_GAPS.md`, `API_SECURITY_MATRIX.md`, `CF_ENDPOINT_SECURITY_MATRIX.md`, `DEPLOYMENT_CONFIGURATION_AUDIT.md`, `BASELINE.md`, `REMAINING_RISKS.md`) are audit/assessment artifacts. Some reflect the previous stack; the current endpoint-level matrix is `CF_ENDPOINT_SECURITY_MATRIX.md`. Treat any document that predates the Cloudflare migration as historical unless it explicitly states otherwise.

---

## 12. Key source pointers

- Cloudflare shared helpers: `functions/api/_shared.ts`
- Middleware: `functions/_middleware.ts`
- D1 schema: `src/db/schema.d1.ts`; D1 db factory: `src/db/d1.ts`
- D1 migrations: `migrations/d1/`
- Previous schema: `src/db/schema.ts`; previous migrations: `migrations/0001-0014*.sql`
- Payment verifier: `src/services/paymentGateway.ts`
- R2/bucket wiring: `wrangler.toml`
- Endpoint security matrix: `docs/audit/CF_ENDPOINT_SECURITY_MATRIX.md`
- Deployment: `docs/DEPLOYMENT.md`