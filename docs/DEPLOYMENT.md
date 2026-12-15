# FAHAMNI Production Deployment & Infrastructure Guide

This document describes the environment requirements, database pooling, multi-replica scheduler coordination, HTTP security policies, observability, and release checks for FAHAMNI.

---

## 1. Required & Optional Environment Variables

Startup validation runs synchronously in `validateStartupEnvironment()` (`src/lib/envConfig.ts`) before the HTTP server binds to a port. In `NODE_ENV=production`, missing or placeholder values fail fast and exit with status `1`.

### Required in Production
| Variable | Description |
| --- | --- |
| `NODE_ENV` | Set to `production` |
| `PORT` | HTTP listen port (default `3000`) |
| `APP_URL` | Canonical HTTPS deployment URL (used for self-referential links & CORS allowlist; must be `https://` in production) |
| `GEMINI_API_KEY` | Server-side Gemini API key (never prefixed with `VITE_`) |
| `DATABASE_URL` / `NEON_DATABASE_URL` | Pooled PostgreSQL/Neon connection URL (`postgresql://...neon.tech/...?sslmode=require`), OR set `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME` |
| `DATABASE_URL_UNPOOLED` | Optional unpooled direct Neon connection URL for Drizzle/SQL migrations & SSE `LISTEN` |

### Recommended / Operational Variables
| Variable | Default | Purpose |
| --- | --- | --- |
| `SQL_SSL` | `disable` | Set `require` when connecting over public IP / TLS outside Cloud SQL Auth Proxy |
| `SQL_POOL_MAX` | `15` | Max PostgreSQL connections per replica (`2`–`100`). Keep `replicas × SQL_POOL_MAX` safely below Cloud SQL `max_connections`. |
| `SQL_POOL_CONNECTION_TIMEOUT_MS` | `10000` | Wait ceiling before returning `503` on pool exhaustion |
| `SQL_POOL_IDLE_TIMEOUT_MS` | `30000` | Idle client eviction threshold |
| `SQL_STATEMENT_TIMEOUT_MS` | `30000` | Per-statement server timeout ceiling |
| `CORS_ALLOWED_ORIGINS` | *(empty)* | Comma-separated additional allowed HTTPS origins (`*` is rejected at startup) |
| `CSP_FRAME_ANCESTORS` | `'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com` | Controls `Content-Security-Policy: frame-ancestors` |
| `TRUST_PROXY_HOPS` | `1` | Express reverse-proxy hop count for `X-Forwarded-For` / `X-Forwarded-Proto` |
| `LOG_LEVEL` | `info` | Structured JSON log level (`debug`, `info`, `warn`, `error`) |
| `SCHEDULER_ENABLED` | `true` | Enables background interval jobs on this instance |
| `DOCUMENT_STORAGE_ROOT` | `./storage/documents` | Directory for managed PDF uploads |
| `CHARGILY_API_KEY` / `CHARGILY_WEBHOOK_SECRET` | *(empty)* | Payment gateway credentials; must be paired if configured |
| `ADMIN_BOOTSTRAP_EMAIL` / `ADMIN_BOOTSTRAP_TOKEN` | *(empty)* | One-time first-admin bootstrap secret (`>= 24` chars); unset after bootstrap |

---

## 2. Multi-Replica Scheduling Without Extra Infrastructure

FAHAMNI runs safely across multiple Cloud Run / container replicas without requiring Redis or an external lock server:

- **PostgreSQL Lease Coordination (`scheduler_leases` table)**: Shared database sweepers (`ai_quota_reclamation`, `rate_limit_cleanup`, `peak_study_reminder_sweep`) acquire atomic row leases via `runWithDistributedSchedulerLock()` (`src/services/schedulerService.ts`). Only one replica runs a job during each lease + cooldown interval; crashed instances automatically yield once `lease_expires_at` passes.
- **Advisory Transaction Locks**: Per-student daily peak reminder delivery also acquires `pg_advisory_xact_lock` inside a transaction (`src/services/peakStudyReminderService.ts`) so concurrent triggers cannot send duplicate daily reminders.
- **Local Filesystem Jobs**: `reconcileOrphanedDocumentFiles()` remains guarded per-instance when `DOCUMENT_STORAGE_ROOT` uses container-local storage (or use a shared volume / disable on secondary replicas with `SCHEDULER_ENABLED=false`).

---

## 3. Health, Readiness & Graceful Shutdown

- **Liveness**: `GET /api/health` and `GET /healthz` return `200 OK` while the Node process is alive and not shutting down, and `503` once `SIGTERM`/`SIGINT` draining starts.
- **Readiness**: `GET /api/ready`, `GET /api/health/ready`, and `GET /readyz` execute a bounded `SELECT 1` database check (`checkDatabaseReadiness(2500)`). Returns `200` when ready or `503` if shutting down or PostgreSQL is unreachable/exhausted.
- **Graceful Shutdown**: On `SIGTERM` or `SIGINT`, the server stops accepting new connections, returns `503` on probes, clears scheduled timers, closes active SSE streams (`closeAllDailyGoalStreams()`), drains open HTTP requests, and closes the PostgreSQL pool (`closeDatabasePool()`).

---

## 4. Static Assets, Security Headers & Bundle Safety

- **Zero Client Secrets**: Never add `VITE_` prefixes to server keys. `npm run verify:secrets` (`scripts/verify-bundle-secrets.ts`) scans `dist/` in CI and fails if `GEMINI_API_KEY`, `SQL_PASSWORD`, webhook secrets, PostgreSQL URIs, private keys, or `firebase-admin` appear in frontend assets. (Firebase's public Web `apiKey` in `firebase-applet-config.json` is intentionally public client config and is safely excluded.)
- **Headers & Popups**: Responses set `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `CSP`, and `Cross-Origin-Opener-Policy: same-origin-allow-popups` (preserving Firebase Google Sign-In popups) alongside `frame-ancestors` (preserving AI Studio preview embedding).
- **Routing & Caching**: Unmatched `/api/*` paths return JSON `404` (never `index.html`). Missing static asset files (e.g. `/assets/*.js`) return `404`. Hashed `/assets/*` bundles use immutable 1-year caching while `dist/index.html` uses `Cache-Control: no-cache`.

---

## 5. Reverse-Proxy, CORS & Forwarding Header Requirements

When deploying FAHAMNI behind a reverse-proxy or load balancer (e.g., Cloud Run, NGINX, Cloudflare, Traefik, AWS ALB):

### 1. Reverse-Proxy Hop Configuration (`TRUST_PROXY_HOPS`)
* Set `TRUST_PROXY_HOPS` to match the exact number of upstream trusted proxy hops in front of the Node application (default: `1`).
* Allowed range: `0` to `10` (validated at server startup).
* When `TRUST_PROXY_HOPS=0`, untrusted `X-Forwarded-Proto` and `X-Forwarded-Host` headers sent by clients are ignored to prevent same-origin host spoofing.
* When `TRUST_PROXY_HOPS > 0`, Express evaluates `X-Forwarded-Proto` and `X-Forwarded-Host` bounded strictly by the configured hop count.

### 2. CORS Allowlist & Origin Policy (`APP_URL` & `CORS_ALLOWED_ORIGINS`)
* `APP_URL` automatically registers its HTTPS origin in the server CORS allowlist.
* Additional allowed origins can be specified as a comma-separated list in `CORS_ALLOWED_ORIGINS` (e.g. `https://partner.fahamni.dz`).
* Wildcard `*` is strictly rejected in production at server startup (`StartupConfigError`).
* Disallowed cross-origin requests on `/api/*` or `OPTIONS` preflight return `403 CORS_ORIGIN_FORBIDDEN`.
* Non-browser / server-to-server clients omitting `Origin` headers are permitted to interact with API endpoints.
* Proxy-stripped `Origin` headers (where an upstream proxy strips `Origin`) cause requests to be treated as non-browser server-to-server calls. Ensure trusted frontends preserve `Origin` headers.

---

## 6. Dependency Vulnerability Notes

CI runs `bun audit` on every push and pull request. Two upstream/transitive advisories exist in dependencies outside the production request path and are tracked intentionally:
1. `drizzle-kit` pulls an older `esbuild` version for CLI schema migrations only; production runtime & Vite builds use patched `esbuild@0.25+`.
2. `firebase` / `firebase-admin` bundle unused Firestore `@grpc/grpc-js` subpackages; FAHAMNI uses Firebase Authentication and Cloud SQL PostgreSQL (no Firestore client/RPC usage). Keep `firebase` and `firebase-admin` on the latest compatible releases.

---

## 6. Database Migrations & Deployment Verification

FAHAMNI uses an explicit, forward-only PostgreSQL migration pipeline (`migrations/*.sql`) tracked in the `schema_migrations` table with SHA-256 integrity checksums.

### Forward Migration Execution
To apply unapplied SQL migrations on a deployment environment:

```bash
npm run db:migrate
```

### Pure Migration Verification
To verify that SQL migrations alone create the exact expected schema on a clean database without drift or missing tables/indexes:

```bash
npm run verify:migrations
```

### Rollback & Repair Guidance for Complex Migrations
PostgreSQL transactions wrap DDL statements (`CREATE TABLE`, `ALTER TABLE`, `CREATE INDEX`). If a migration fails mid-execution:
1. The transaction rolls back automatically, leaving the database state at the previous migration version.
2. Fix the SQL migration file.
3. If a migration checksum changes after manual hotfix in non-production environments, update the corresponding `schema_migrations` row or execute `npm run db:migrate` with a new incremental version number.
4. **Destructive Rollbacks**: Column deletions and table drops are prohibited in forward migrations to prevent data loss. Deprecated columns should be marked optional before removal in a subsequent major version.
