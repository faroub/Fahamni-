> **HISTORICAL RECORD — not current operational guidance.** This document describes the previous Express + PostgreSQL (Cloud SQL) + Vercel architecture and is preserved for audit traceability. The active Cloudflare Pages + D1 + R2 architecture is in [../ARCHITECTURE.md](../ARCHITECTURE.md); deployment is in [../DEPLOYMENT.md](../DEPLOYMENT.md).

# FAHAMNI — Architecture Review

**Date:** 2026-12-23  
**Repository:** `faroub/Fahamni-`  

---

## 1. Application Architecture Overview

FAHAMNI is an Algerian BAC, BEM & University AI learning platform with a full-stack TypeScript architecture:

- **Backend:** Express.js (Node.js 22), TypeScript, ESM modules
- **Database:** PostgreSQL 16 (Cloud SQL), Drizzle ORM, `pg` connection pool
- **Frontend:** React + Vite SPA, KaTeX for math rendering, Tailwind CSS
- **AI:** Google Gemini (`@google/genai`), server-side only
- **Payments:** Chargily Pay V2 (webhook-driven settlement)
- **Auth:** Firebase Authentication (ID tokens, server-side verification)
- **Document storage:** Confined POSIX filesystem (configurable: `single_replica_local` / `shared_posix` / `s3`)
- **Scheduling:** Distributed advisory-lock scheduler (PostgreSQL `pg_advisory_xact_lock`)
- **Real-time:** Server-Sent Events (SSE) for study goals, multi-replica via PostgreSQL `LISTEN`/`NOTIFY`

---

## 2. Backend Layer Structure

```
server.ts                      — App factory, HTTP server, graceful shutdown, scheduler
src/middleware/
  auth.ts                      — Firebase ID token verification, RBAC middleware
  httpSecurity.ts              — CORS, CSP, security headers, health/readiness, in-flight tracker
src/routes/
  accountAndAdminRoutes.ts     — Auth, bootstrap, admin, document routes
  studentWorkspaceRoutes.ts    — Dashboard, exams, payments, webhooks
  tutorAndPracticeRoutes.ts    — AI tutor, practice, mock exams
  aiRouteHelpers.ts            — Gemini client helpers
src/db/
  index.ts                     — Pool creation, readiness check, pool close, cross-replica listen
  connectionConfig.ts          — PostgreSQL connection URL parsing, validation
  schema.ts                    — Drizzle schema, CHECK constraints, indexes
  users.ts                     — Account lifecycle, admin bootstrap, RBAC
  documents.ts                 — Document storage, path confinement, orphan reconciliation
  subscriptions.ts             — Payment settlement, wallet, subscription state machine
src/services/
  documentStorage.ts           — Storage adapter factory (local/S3), path confinement
  paymentGateway.ts            — Chargily webhook verification, settlement
  aiQuotaService.ts            — AI quota reservations, daily rollover
  aiSecurityService.ts         — Prompt injection firewall, rate limiting
  schedulerService.ts          — Distributed scheduler locks, lease management
  studyGoalService.ts          — SSE hub, cross-replica listener
src/lib/
  envConfig.ts                 — Startup env validation, fail-closed on missing/invalid config
  firebase-admin.ts            — Firebase Admin SDK initialization
  logger.ts                    — Structured logging with correlation IDs
```

---

## 3. Database Architecture

- **Connection pool:** `pg.Pool` with bounded max connections, SSL mode configurable
- **Readiness check:** `SELECT 1` with 2.5s timeout, transient/exhaustion error classification
- **Distributed locks:** `pg_advisory_xact_lock` for scheduler jobs; lease rows in `scheduler_leases` table
- **CHECK constraints:** Wallet non-negative balances, ledger math consistency, entry type validity
- **Migrations:** Numbered SQL files, advisory-locked migration runner, checksums, idempotent
- **Multi-replica:** PostgreSQL `LISTEN`/`NOTIFY` for SSE fan-out across replicas

---

## 4. Security Architecture

- **Authentication:** Firebase ID tokens verified server-side on every protected request; `checkRevoked: true`
- **Authorization:** Role-based (`STUDENT`/`TEACHER`/`ADMIN`) enforced via middleware; sensitive admin operations require `X-Admin-Confirm` header
- **CORS:** Explicit origin allowlist; no wildcard reflection; credentials only for allowed origins
- **CSP:** Production CSP removes `'unsafe-eval'`; API CSP uses `default-src 'none'`
- **Body size limits:** Route-scoped (256 KB default, 14 MB for AI/upload routes)
- **Document path confinement:** Realpath validation prevents path traversal
- **Secret handling:** No secrets in client bundles; `verify:secrets` scans built assets including source maps

---

## 5. Key Dependencies

| Package | Purpose | Production Runtime |
|---------|---------|-------------------|
| `express` | Web framework | Yes |
| `pg` | PostgreSQL client | Yes |
| `drizzle-orm` | ORM / schema | Yes |
| `@google/genai` | Gemini AI client | Yes (server-side) |
| `firebase-admin` | Firebase Auth verification | Yes (server-side) |
| `zod` | Runtime validation | Yes |
| `vite` | Frontend build tool | Build only |
| `react` | Frontend UI | Yes (client bundle) |
| `katex` | Math rendering | Yes (client bundle) |
| `c8` | V8 coverage reporter | Dev only |
| `esbuild` | Build bundling (drizzle-kit) | Dev only |

---

## 6. Deployment Architecture

```
External CD Platform
├── Container (Cloud Run / similar)
│   ├── Express server (server.ts)
│   ├── PostgreSQL connection pool
│   ├── Document storage (POSIX local or shared)
│   └── Scheduler (distributed locks)
├── PostgreSQL 16 (Cloud SQL)
└── Secret Manager (GEMINI_API_KEY, webhook secrets, etc.)

CI Pipeline (.github/workflows/ci.yml)
├── build-verify-and-audit (lint, build, verify:secrets, verify:bundle-budget, audit:deps)
├── qa-suite-and-coverage (isolated PostgreSQL 16, test:coverage)
├── browser-e2e-suite (Playwright Chromium desktop + mobile)
└── ci-release-authorization (gate certification, no deployment)
```

**Deployment contract:** External CD must run `npm run db:migrate` before traffic shift, verify `GET /api/health` and `GET /api/ready` return 200, and abort/restore on probe failure.
