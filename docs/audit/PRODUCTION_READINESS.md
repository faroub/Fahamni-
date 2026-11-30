# FAHAMNI — Production Readiness & Operations Checklist (PROMPT 9)

**Date:** 2026-11-30  
**Repository:** `faroub/Fahamni-`  
**Release Verdict:** **GO — READY FOR PRODUCTION DEPLOYMENT**

---

## 1. Production Readiness Gate Summary

| Gate | Command | Result | Status |
| :--- | :--- | :--- | :---: |
| **TypeScript Static Analysis** | `npm run lint` (`tsc --noEmit`) | `0` errors across client, server, routes, services, DB, and tests | **PASS** |
| **Production Frontend Bundle** | `npm run build` (`vite build`) | Built `dist/` in `1.38s` with 12 code-split view chunks | **PASS** |
| **Client Bundle Secret Scan** | `npm run verify:secrets` | `{"event":"bundle_secret_scan_passed","scannedFiles":28}` | **PASS** |
| **Supply-Chain Vulnerability Gate** | `npm run audit:deps` | `{"event":"dependency_audit_gate_passed","blockedCount":0}` | **PASS** |
| **Idempotent Database Migrations** | `npm run db:migrate` | `7/7` SQL migrations (`0004`–`0010`) verified in `schema_migrations` | **PASS** |
| **Full Automated QA & Coverage Suite** | `npm run test:coverage` | `14/14` test files (`119/119` checks, `0` failed, `84.09%` statement coverage) | **PASS** |

---

## 2. Pre-Deployment Environment & Configuration Checklist

1. **Database & Migrations (`DATABASE_URL`):**
   - Provision managed PostgreSQL 15+ (Cloud SQL for PostgreSQL) with SSL/TLS enabled.
   - Run `npm run db:migrate` during the release step prior to starting new application replicas. The migration runner acquires `pg_advisory_lock(74839201)`, verifies SHA-256 checksums for `0004` through `0010`, and applies any pending migrations transactionally.
2. **Authentication & Bootstrap (`FIREBASE_PROJECT_ID`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `ADMIN_BOOTSTRAP_SECRET`):**
   - Set `FIREBASE_PROJECT_ID` and `FIREBASE_SERVICE_ACCOUNT_JSON` (or workload identity ADC).
   - If bootstrapping the very first administrator on an empty database, set a high-entropy `ADMIN_BOOTSTRAP_SECRET` (`>= 16` chars), invoke `POST /api/admin/bootstrap` once, and remove `ADMIN_BOOTSTRAP_SECRET` afterward.
3. **AI Service (`GEMINI_API_KEY`):**
   - Provide `GEMINI_API_KEY` solely in server-side environment variables. Never prefix with `VITE_`.
4. **Payment Gateway (`CHARGILY_SECRET_KEY`, `CHARGILY_WEBHOOK_SECRET`, `CHARGILY_MODE`):**
   - Set `CHARGILY_MODE=live` (or `test` in staging) along with `CHARGILY_SECRET_KEY` and `CHARGILY_WEBHOOK_SECRET` (`>= 16` chars).
   - Configure the Chargily V2 webhook endpoint to `https://<production-domain>/api/webhooks/payments/chargily`.
5. **HTTP Security & Reverse Proxy (`ALLOWED_ORIGINS`, `TRUST_PROXY_HOPS`, `CSP_FRAME_ANCESTORS`):**
   - Set `NODE_ENV=production`, `ALLOWED_ORIGINS=https://<production-domain>`, and `TRUST_PROXY_HOPS=1` behind Cloud Run / ALB / Nginx.
6. **Health & Readiness Probes:**
   - Configure liveness probe on `GET /api/health/live` (`200 OK`) and readiness probe on `GET /api/health/ready` (`200 OK` when PostgreSQL pool responds within timeout).

---

## 3. Rollback Procedure

- **Application Rollback:** Revert traffic to the previous immutable container revision. Because `src/routes/*` and `server.ts` preserved 100% backward-compatible REST endpoints and response schemas, zero client API breakage occurs on application rollback.
- **Database Rollback:** Migration `0010_domain_constraints_and_ledger.sql` is strictly additive (`CREATE TABLE IF NOT EXISTS schema_migrations` and `ADD CONSTRAINT ... CHECK (...) NOT VALID` + `VALIDATE CONSTRAINT`). It remains 100% compatible with previous application revisions without requiring destructive `DROP` operations.
