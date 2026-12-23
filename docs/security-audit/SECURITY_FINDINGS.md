# FAHAMNI — Security Findings & Remediation Status

**Date:** 2026-12-23  
**Repository:** `faroub/Fahamni-`  
**Classification:** All findings are either confirmed defects (fixed) or verified controls (no defect). No unresolved critical or high-severity vulnerabilities.

---

## 1. Confirmed Vulnerabilities Fixed

| ID | Severity | Domain | Description | Fix | Status | Commit |
|----|----------|--------|-------------|-----|--------|--------|
| VULN-01 | High | E2E Test Harness | Premature `process.exit()` in Playwright failure branch bypassed `finally` cleanup, leaving temp document storage and QA server running | Capture exit code, run cleanup in `finally`, preserve original exit code | Fixed | `ec88a65` |
| VULN-02 | High | Database Isolation | `resolvePgConnection()` URL path returned `parsed.database` without `_test` suffix validation in test mode; `DATABASE_URL` could bypass test DB isolation | Added test-mode DB name validation to URL connection path | Fixed | `b6165fa` |
| VULN-03 | Medium | Document Storage | `LocalFilesystemAdapter.list()` excluded staging keys (`.pdf.tmp`); orphan reconciliation couldn't see staged files | `list()` now matches both `SAFE_STORAGE_KEY_RE` and `SAFE_STAGING_KEY_RE` | Fixed | `8ea1a44` |
| VULN-04 | Medium | Performance | `loadEstimatedAiActivityForUser()` scanned all AI messages per user with no `.limit()` — O(n) memory/CPU for power users | Added `AI_ACTIVITY_ESTIMATE_ROW_LIMIT = 2000` + `.limit()`; composite index via migration `0014` | Fixed | `a870c0a` |
| VULN-05 | Medium | Production Resilience | HTTP server had no `error` event handler; EADDRINUSE/bind failure crashed without clean log or exit code | Added `httpServer.on('error', ...)` handler that logs and exits with code 1 | Fixed | `137cbc5` |
| VULN-06 | Low | Dependency Audit | Stale exception `glob` GHSA-c6wh-w8c3-cv3g (resolved upstream) caused `npm run audit:deps` to fail closed | Removed stale exception; gate now passes with 0 stale exceptions | Fixed | `0285972` |

---

## 2. Verified Security Controls (No Defect Found)

| Domain | Control | Location | Verification |
|--------|---------|----------|--------------|
| Authentication | Firebase ID token verification with `checkRevoked: true`, email verification, deactivated account rejection | `src/middleware/auth.ts` | Prompt 04 audit |
| Authorization | Server-authoritative RBAC; privileged field rejection on profile/onboarding | `src/middleware/auth.ts`, `src/routes/accountAndAdminRoutes.ts` | Prompt 04 audit |
| Mass-assignment protection | `.strict()` Zod schemas; privileged fields (`role`, `planTier`, `creditsDzd`, `isActive`, `uid`, `email`) rejected | `src/routes/apiSchemas.ts` | Prompt 04 audit |
| IDOR protection | User-controlled IDs cannot substitute another student's records; ownership verified server-side | `src/db/users.ts`, route handlers | Prompt 04 audit |
| Session revocation | Revoked Firebase sessions rejected via `checkRevoked` | `src/lib/firebase-admin.ts` | Prompt 04 audit |
| Admin bootstrap | `pg_advisory_xact_lock`, constant-time `timingSafeEqual`, email restrictions, one-time provisioning, admin-count protection | `src/db/users.ts` | Prompt 05 audit |
| Webhook authenticity | HMAC-SHA256 over raw body with `timingSafeEqual`, 300s replay window, `(provider, event_id)` dedup | `src/services/paymentGateway.ts` | Prompt 06 audit |
| Financial integrity | Wallet CHECK constraints (`credits_dzd >= 0`), `FOR UPDATE` locking, atomic settlement | `src/db/schema.ts`, `src/db/subscriptions.ts` | Prompts 06–07 audit |
| AI quota | Reservation→commit/release lifecycle, UTC daily rollover, distributed rate limiting | `src/services/aiQuotaService.ts` | Prompt 08 audit |
| Prompt injection | `<student_input_untrusted>` delimiters, Zod output validation, point clamping | `src/services/aiSecurityService.ts` | Prompt 08 audit |
| Document path confinement | Realpath checks, PDF magic header validation, active-content scanning | `src/services/documentStorage.ts`, `src/db/documents.ts` | Prompt 09 audit |
| HTTP security headers | CSP, HSTS (production), X-Content-Type-Options, Referrer-Policy, Permissions-Policy | `src/middleware/httpSecurity.ts` | Prompt 14 audit |
| CORS | Explicit origin allowlist, no wildcard reflection, credentials only for allowed origins | `src/middleware/httpSecurity.ts` | Prompt 14 audit |
| Graceful shutdown | In-flight drain, scheduler abort, SSE hub shutdown, DB pool close | `server.ts` | Prompt 14 audit |
| Health/readiness | `/api/health` (liveness) vs `/api/ready` (readiness + DB check) | `src/middleware/httpSecurity.ts` | Prompt 14 audit |
| Error handling | Generic production error messages, no stack traces or credential leakage | `src/middleware/httpSecurity.ts` | Prompt 14 audit |
| Secret scanning | `verify:secrets` scans `dist/` including source maps; CI runs on PRs | `scripts/verify-bundle-secrets.ts` | Prompt 03 audit |
| Dependency audit | Zero critical/unapproved advisories; exceptions expire and fail closed | `scripts/audit-dependencies.ts` | Prompt 03 audit |

---

## 3. Potential Weaknesses (Recommendations, Not Defects)

| Area | Description | Recommendation |
|------|-------------|----------------|
| Multi-replica document storage | Local filesystem storage doesn't survive across replicas without shared POSIX mount | Use shared POSIX volume or S3 for multi-replica; `validateStartupEnvironment()` fails closed if misconfigured |
| External CD | CI terminates at authorization gate; no deployment workflow in repo | Enforce external CD contract: `db:migrate`, health/readiness probes, rollback on probe failure |
| SSE `LISTEN`/`NOTIFY` | Requires session pooling, not transaction pooling | Use dedicated non-pooled client for SSE listener or direct PostgreSQL connections |
| Transitive dependency advisories | 5 reviewed exemptions expiring 2027-03-31 | Monitor Dependabot; merge upstream `firebase`, `drizzle-kit`, `c8` releases |
| Container ephemeral storage | Container restarts erase local document storage | Mount persistent volume for document storage root |

---

## 4. Remediation Status Summary

- **Confirmed vulnerabilities:** 6 identified, 6 fixed (100%)
- **Verified controls:** 20+ security controls confirmed operational
- **Unresolved critical/high:** 0
- **Tests removed or weakened:** 0
- **Security exceptions introduced:** 0 (1 stale exception removed)
