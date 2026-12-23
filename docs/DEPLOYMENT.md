# FAHAMNI Production Deployment & Infrastructure Guide — Cloudflare Pages + D1 + R2

This document describes the environment requirements, D1 database configuration, R2 object storage, HTTP security policies, observability, and release checks for FAHAMNI deployed on Cloudflare Pages Functions.

---

## 1. Required & Optional Environment Variables

Startup validation runs synchronously before the Pages Functions bind. In production, missing or placeholder values fail fast.

### Required in Production
| Variable | Description |
|----------|-------------|
| `GEMINI_API_KEY` | Server-side Gemini API key (never prefixed with `VITE_`) |
| `FIREBASE_PROJECT_ID` | Firebase project ID for JWT verification |
| `CHARGILY_API_KEY` / `CHARGILY_WEBHOOK_SECRET` | Payment gateway credentials; must be paired if configured |
| `ADMIN_BOOTSTRAP_EMAIL` / `ADMIN_BOOTSTRAP_TOKEN` | One-time first-admin bootstrap secret (`>= 24` chars); unset after bootstrap |

### Recommended / Operational Variables
| Variable | Default | Purpose |
|----------|---------|---------|
| `CORS_ALLOWED_ORIGINS` | *(empty)* | Comma-separated additional allowed HTTPS origins (`*` is rejected) |
| `CSP_FRAME_ANCESTORS` | `'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com` | Controls `Content-Security-Policy: frame-ancestors` |
| `LOG_LEVEL` | `info` | Structured JSON log level (`debug`, `info`, `warn`, `error`) |
| `SCHEDULER_ENABLED` | `true` | Enables background cron jobs via Cloudflare Cron Triggers |

---

## 2. Cloudflare Pages Functions Architecture

FAHAMNI runs as Pages Functions at `functions/api/`. Each route file maps to an HTTP endpoint:

- `functions/api/_shared.ts` — Shared D1 DB factory (`createD1Db`), Firebase RS256 JWT verification, response helpers (`jsonResponse`/`errorResponse`/`parseJsonBody`), `authenticateRequest()`
- `functions/api/_middleware.ts` — CORS preflight + security headers
- Route files under `functions/api/` expose `onRequestGet`, `onRequestPost`, `onRequestPut`, `onRequestPatch`, `onRequestDelete` handlers

### D1 Database
- Schema: `src/db/schema.d1.ts` (Drizzle SQLite schema, 40+ tables)
- Migrations: `migrations/d1/0001-0006.sql`
- DB access: `createD1Db(context.env)` returns a Drizzle D1 instance

### R2 Object Storage
- Documents (PDFs) are stored in R2, replacing local filesystem storage
- `documents` table stores `r2_key`, `r2_url`, `storage_key`, `sha256_checksum`, metadata

### Cron Triggers
- Background jobs (AI quota reclamation, rate limit cleanup, peak study reminders) run via Cloudflare Cron Triggers instead of in-process schedulers

---

## 3. Health, Readiness & Graceful Shutdown

- **Liveness**: `GET /api/health` returns `200 OK` while the function is active.
- **Readiness**: D1 connectivity is verified on first request; D1 is serverless with automatic connection management.
- **Graceful Shutdown**: Pages Functions are ephemeral per-request; no long-running process to drain.

---

## 4. Static Assets, Security Headers & Bundle Safety

- **Zero Client Secrets**: Never add `VITE_` prefixes to server keys. `npm run verify:secrets` scans `dist/` in CI and fails if `GEMINI_API_KEY`, webhook secrets, private keys, or `firebase-admin` appear in frontend assets. (Firebase's public Web `apiKey` in `firebase-applet-config.json` is intentionally public client config and is safely excluded.)
- **Headers & Popups**: Responses set `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `CSP`, and `Cross-Origin-Opener-Policy: same-origin-allow-popups` (preserving Firebase Google Sign-In popups) alongside `frame-ancestors` (preserving AI Studio preview embedding).
- **Routing & Caching**: Unmatched `/api/*` paths return JSON `404` (never `index.html`). Missing static asset files return `404`. Hashed `/assets/*` bundles use immutable 1-year caching while `dist/index.html` uses `Cache-Control: no-cache`.

---

## 5. CORS & Forwarding Header Requirements

When deploying FAHAMNI on Cloudflare Pages:

### 1. CORS Allowlist & Origin Policy (`APP_URL` & `CORS_ALLOWED_ORIGINS`)
* `APP_URL` automatically registers its HTTPS origin in the CORS allowlist via `_middleware.ts`.
* Additional allowed origins can be specified as a comma-separated list in `CORS_ALLOWED_ORIGINS` (e.g. `https://partner.fahamni.dz`).
* Wildcard `*` is strictly rejected at function startup.
* Disallowed cross-origin requests on `/api/*` or `OPTIONS` preflight return `403 CORS_ORIGIN_FORBIDDEN`.
* Non-browser / server-to-server clients omitting `Origin` headers are permitted to interact with API endpoints.

---

## 6. Dependency Vulnerability Notes

CI runs `bun audit` on every push and pull request. Two upstream/transitive advisories exist in dependencies outside the production request path and are tracked intentionally:
1. `drizzle-kit` pulls an older `esbuild` version for CLI schema migrations only; production runtime & Vite builds use patched `esbuild@0.25+`.
2. `firebase` / `firebase-admin` bundle unused Firestore `@grpc/grpc-js` subpackages; FAHAMNI uses Firebase Authentication (no Firestore client/RPC usage). Keep `firebase` and `firebase-admin` on the latest compatible releases.

---

## 7. Database Migrations & Deployment Verification

FAHAMNI uses an explicit, forward-only D1 SQL migration pipeline (`migrations/d1/0001-0006.sql`) tracked in D1 via Wrangler migrations.

### Forward Migration Execution
To apply unapplied SQL migrations on a deployment environment:

```bash
npx wrangler d1 migrations apply <D1_DATABASE_NAME>
```

### Pure Migration Verification
To verify that SQL migrations alone create the exact expected schema on a clean database:

```bash
npm run verify:migrations
```

### Rollback & Repair Guidance
D1 SQLite migrations wrap DDL statements. If a migration fails mid-execution:
1. Fix the SQL migration file.
2. Apply the corrected migration via `npx wrangler d1 migrations apply`.
3. **Destructive Rollbacks**: Column deletions and table drops are prohibited in forward migrations to prevent data loss. Deprecated columns should be marked optional before removal in a subsequent major version.

---

## 8. R2 Document Storage

PDF documents are stored in Cloudflare R2:

- `documents.r2_key` — R2 object key
- `documents.r2_url` — Public R2 URL
- `documents.storage_key` — Internal unique storage key
- `documents.sha256_checksum` — SHA-256 integrity checksum

Admin document reconciliation (`POST /api/admin/documents/reconcile`) identifies orphaned R2 objects and missing database rows.
