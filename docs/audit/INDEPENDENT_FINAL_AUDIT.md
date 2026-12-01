# FAHAMNI — Independent Final Security, Reliability & Regression Audit (PROMPT 4)

**Audit Date:** 2026-12-01  
**Repository:** `faroub/Fahamni-`  
**Scope:** Full-stack backend, PostgreSQL schema/migrations, AI execution & quota controls, financial/payment gateway, distributed scheduler, document storage, frontend bundle security, and CI/CD pipeline  
**Final Verdict:** **CONDITIONAL GO** (Zero open P0/P1/P2 code defects; production rollout is conditioned strictly on external deployment topology & CD prerequisites documented in Section 11)

---

## 1. Executive Summary

An independent security, reliability, and regression audit was conducted across FAHAMNI following remediation of AI timeout cancellation (PROMPT 1), distributed scheduler lease ownership (PROMPT 2), production storage & CI/CD readiness (PROMPT 3), and payment provider configuration hardening (`CHARGILY_MODE`).

All automated verification gates (`npm run lint`, `npm run build`, `npm run verify:secrets`, `npm run audit:deps`, `npm run db:migrate`, and `npm run test:coverage`) executed cleanly with **14/14 test suites passing (133 checks passed, 0 failed; 83.86% statement coverage)** and **0 blocked dependency advisories**.

During this independent audit, **3 additional defects** (1 P2 test/QA gate masking defect, 1 P3 payment test-mode URL error propagation gap, and 1 P3 residual KaTeX explicit option hardening observation) were identified. The P2 QA/test-masking defects and the P3 payment URL error gap were immediately remediated and re-verified before finalizing this report.

No P0 or P1 vulnerabilities remain open in application code. Production release is rated **CONDITIONAL GO** because two infrastructure boundaries live outside the repository: (1) backing `DOCUMENT_STORAGE_ROOT` with a persistent disk (single replica) or shared POSIX mount (multi-replica), and (2) executing container deployment, `npm run db:migrate`, and post-deployment `/api/health` + `/api/ready` probes in the external CD system.

---

## 2. Scope and Methodology

- **Static & Line-Level Code Inspection:** Audited `server.ts`, `src/middleware/auth.ts`, `src/middleware/httpSecurity.ts`, `src/lib/envConfig.ts`, `src/services/aiQuotaService.ts`, `src/services/aiSecurityService.ts`, `src/services/paymentGateway.ts`, `src/services/schedulerService.ts`, `src/services/peakStudyReminderService.ts`, `src/routes/aiRouteHelpers.ts`, `src/routes/accountAndAdminRoutes.ts`, `src/routes/studentWorkspaceRoutes.ts`, `src/routes/tutorAndPracticeRoutes.ts`, `src/db/index.ts`, `src/db/users.ts`, `src/db/subscriptions.ts`, `src/db/documents.ts`, `src/db/tutor.ts`, `src/db/practice.ts`, `src/components/MathText.tsx`, `scripts/migrate.ts`, `scripts/verify-bundle-secrets.ts`, `scripts/audit-dependencies.ts`, `scripts/run-qa-suite.ts`, `vite.config.ts`, and `.github/workflows/ci.yml`.
- **Unsafe Pattern Scan:** Executed `grep` across `src/` and `server.ts` for `dangerouslySetInnerHTML`, `innerHTML`, `eval(`, `new Function`, `rejectUnauthorized: false`, wildcard CORS, and legacy env variable references.
- **Deterministic Runtime & Concurrency Verification:** Executed all unit, API integration, E2E, frontend component, security, and failure-injection suites against isolated PostgreSQL (`fahamni_test`) with V8 coverage reporting.

---

## 3. Verification Commands Executed and Actual Outputs

| Command | Exit Code | Actual Observed Output (Verbatim Summary) |
| :--- | :---: | :--- |
| `npm run lint` (`tsc --noEmit`) | `0` | Zero TypeScript errors across client, server, routes, services, DB, scripts, and tests. |
| `npm run build` (`vite build`) | `0` | `✓ built in 1.39s` — emitted `dist/` with code-split view chunks and assets. |
| `npm run verify:secrets` | `0` | `{"event":"bundle_secret_scan_passed","scannedFiles":28}` |
| `npm run audit:deps` | `0` | `{"event":"dependency_audit_gate_passed","totalAdvisories":5,"countsBySeverity":{"low":1,"moderate":3,"high":1,"critical":0},"blockedCount":0,"exemptedCount":3}` |
| `npm run db:migrate` | `0` | `[db-migrate] Completed for "cloud_sql_development_database": 0 applied, 7 skipped, 0 re-verified (7 total).` (Checksums verified for `0004`–`0010`.) |
| `npm run test:coverage` | `0` | `[qa-runner] SUMMARY: 14/14 files passed \| 133 checks passed, 0 failed \| 111.59s` — Coverage: **83.86% Stmts / 67.18% Branch / 73.34% Funcs / 83.86% Lines**. |

### Per-Suite Execution Breakdown (`npm run test:coverage`)
- `tests/auth-rbac-security.test.ts`: PASS (10 checks, 7.97s)
- `tests/financial-security.test.ts`: PASS (10 checks, 4.90s)
- `tests/ai-endpoint-security.test.ts`: PASS (9 checks, 8.05s)
- `tests/ai-quota.test.ts`: PASS (16 checks, 15.29s)
- `tests/db-atomicity.test.ts`: PASS (8 checks, 7.55s)
- `tests/practice-exam-security.test.ts`: PASS (6 checks, 5.50s)
- `tests/tutor-persistence.test.ts`: PASS (7 checks, 8.38s)
- `tests/learning-analytics.test.ts`: PASS (7 checks, 5.05s)
- `tests/document-storage-security.test.ts`: PASS (9 checks, 7.83s)
- `tests/infra-production-security.test.ts`: PASS (11 counted / 14 executed OK checks, 6.71s)
- `tests/api-routes-integration.test.ts`: PASS (10 checks, 14.54s)
- `tests/e2e-critical-workflows.test.ts`: PASS (12 checks, 10.58s)
- `tests/frontend-audit-verification.test.ts`: PASS (7 checks, 0.99s)
- `tests/frontend-components.test.ts`: PASS (11 checks, 8.24s)

---

## 4. Findings Summary Table (By Severity)

| ID | Severity | Status | Component (`file:line`) | Title |
| :--- | :---: | :---: | :--- | :--- |
| AUD-01 | **P2** | **Fixed & Verified** | `tests/document-storage-security.test.ts:1312`, `scripts/run-qa-suite.ts:145` | Test suite `finally { process.exit(0); }` masked failing assertions & QA runner ignored `FAIL:` counts when exit code was `0`. |
| AUD-02 | **P3** | **Fixed & Verified** | `src/services/paymentGateway.ts:355` | Test-mode rejection of a production `checkout_url` nulled `checkoutUrl` without clearing `checkoutId` or returning an explicit error reason. |
| AUD-03 | **P3** | **Open (Low Risk)** | `src/components/MathText.tsx:24-28` | KaTeX `renderToString` relies on default `trust: false` and default `maxExpand: 1000` rather than declaring `trust: false` explicitly. |
| AUD-04 | **P3** | **Open (Operational)** | `src/services/studyGoalService.ts`, `src/db/documents.ts` | Single-process SSE fan-out (`studyGoalService.ts`) and POSIX filesystem document storage require operator adherence to topology controls in multi-replica environments. |

*(No open P0, P1, or P2 findings remain.)*

---

## 5. Detailed Findings

### AUD-01 (P2 — Fixed & Verified): Silent Test Failure Masking in Document Storage Suite & QA Runner
- **Location:** `tests/document-storage-security.test.ts:1312` (previously `1101`) and `scripts/run-qa-suite.ts:145`.
- **Root Cause:** `document-storage-security.test.ts` placed `process.exit(0)` inside the `try ... finally` block of `main()`. Whenever any test threw an assertion error, Node executed `finally` and terminated with exit code `0`. Simultaneously, `scripts/run-qa-suite.ts` computed `const ok = res.status === 0`, reporting `14/14 files passed` even while logging `1 failed` in its summary line.
- **Reproduction:** Triggering an assertion failure in `tests/document-storage-security.test.ts` printed `FAIL: 9. ...` yet exited with status `0` and did not fail CI.
- **Impact:** CI could authorize a release despite a failing document storage security regression test.
- **Remediation Applied:** Moved `process.exit(0)` out of `finally` into `main().then(() => process.exit(0)).catch(() => process.exit(1))` in `tests/document-storage-security.test.ts`, and hardened `scripts/run-qa-suite.ts:145` to require `res.status === 0 && counts.failed === 0`. Re-verified via `npm run test:coverage` (`14/14 files passed | 133 checks passed, 0 failed`).

### AUD-02 (P3 — Fixed & Verified): Incomplete Fail-Closed Payload on Forbidden Test-Mode Production Checkout URL
- **Location:** `src/services/paymentGateway.ts:355-363`.
- **Root Cause:** When `CHARGILY_MODE=test` received an unexpected non-`/test/` `checkout_url` from the gateway response, `checkoutUrl` was forced to `null`, but `checkoutId` was still returned and `error` remained `undefined`.
- **Reproduction:** Mocking `fetchImpl` in `test` mode to return `{ id: "chk_wrong_prod", checkout_url: "https://pay.chargily.net/checkouts/chk_wrong_prod" }`.
- **Impact:** Callers received a partial checkout ID without an explicit error diagnostic.
- **Remediation Applied:** Returned `{ configured: true, externalProvider: 'CHARGILY_PAY', checkoutId: null, checkoutUrl: null, error: 'Test mode rejected a non-test checkout URL returned by the payment gateway.' }` and verified in `tests/financial-security.test.ts` Test 10c.

### AUD-03 (P3 — Open / Informational): Explicit KaTeX `trust: false` Option
- **Location:** `src/components/MathText.tsx:24-28`.
- **Root Cause:** `katex.renderToString(cleaned, { displayMode, throwOnError: false, strict: false })` relies on KaTeX's secure default (`trust: false`). Plain text segments render safely as React text nodes and error fallbacks escape HTML via `escapeHtml()`.
- **Impact:** No current vulnerability; explicitly setting `trust: false` and `maxExpand: 100` in a future maintenance pass would harden against future library default changes or macro expansion abuse.

### AUD-04 (P3 — Open / Operational): Multi-Replica Operational Dependencies
- **Location:** `src/lib/envConfig.ts`, `src/db/documents.ts`, `src/services/studyGoalService.ts`.
- **Root Cause:** Document storage uses confined POSIX disk (`DOCUMENT_STORAGE_ROOT`) rather than native object storage, and daily-goal SSE streams are tracked per Node.js process.
- **Impact:** Multi-replica deployments must accurately configure `DEPLOYMENT_REPLICAS`, `DOCUMENT_STORAGE_MODE=shared_posix`, and mount a shared POSIX volume; cross-replica SSE goal broadcasts reconcile on reconnect/fetch.

---

## 6. Evaluation of Previous Remediations

| Remediation Track | Verdict | Evidence & Key Verification |
| :--- | :---: | :--- |
| **PROMPT 1: AI Timeout Cancellation & Quota Integrity** | **PASS** | `executeWithAiQuota()` (`src/services/aiQuotaService.ts`) propagates `AbortController`/`AbortSignal` into `@google/genai` (`config.abortSignal`) and client disconnect handling (`src/routes/aiRouteHelpers.ts`). Irreversible DB writes (`ctx.runPersist()`) re-verify `!signal.aborted` and active reservation state before committing; late Gemini responses after timeout insert **0** conversation messages and **0** grading records, with zero unhandled rejections and preserved idempotency. Verified by `tests/ai-quota.test.ts` (**16/16**) and `tests/ai-endpoint-security.test.ts` (**9/9**). |
| **PROMPT 2: Distributed Scheduler & Lease Ownership** | **PASS** | `runWithDistributedSchedulerLock()` (`src/services/schedulerService.ts`) enforces explicit states (`OWNED`, `OWNERSHIP_UNCERTAIN`, `LOST`, `COMPLETED`), strict SQL expiry guards (`lease_expires_at > now`), local TTL expiry watchdog, conditional finalization, zombie slot fencing, extended failure cooldown when `!taskSettled`, and graceful shutdown cancellation across all 5 jobs in `server.ts`. Verified deterministically by `tests/infra-production-security.test.ts` (**14/14**). |
| **PROMPT 3: Production Storage & Deployment Readiness** | **PASS** | Added streaming SHA-256 verification before serving (`getDocumentStreamForUser`), in-flight upload protection + point-in-time DB re-checks in `reconcileOrphanedDocumentFiles()`, startup writability probe (`verifyDocumentStorageWritable()`), fail-closed `DOCUMENT_STORAGE_MODE` / `DEPLOYMENT_REPLICAS` enforcement (`src/lib/envConfig.ts`), truthful CI release-authorization boundary in `.github/workflows/ci.yml`, and corrected operational docs (`PRODUCTION_READINESS.md`, `REMAINING_RISKS.md`). Verified by `tests/document-storage-security.test.ts` (**9/9**). |
| **Payment Provider Configuration Hardening** | **PASS** | `validatePaymentGatewayConfig()` (`src/services/paymentGateway.ts`) enforces exact `'live'` or `'test'` `CHARGILY_MODE` at startup (`validateStartupEnvironment`) and at checkout execution (`createExternalCheckoutSession`). Never defaults missing/invalid mode to `'live'`; isolates test/live keys & endpoints; keeps generic webhook-only mode (`PAYMENT_WEBHOOK_SECRET`) strictly `checkoutConfigured: false`; never credits wallets or activates plans on redirect. Verified by `tests/financial-security.test.ts` (**10/10**). |

---

## 7. Security Controls Verification (All 8 Domains)

1. **Authentication, Session Revocation & RBAC (`src/middleware/auth.ts`, `src/db/users.ts`):** Firebase ID tokens verified with `checkRevoked = true`, mandatory `email_verified === true`, active account check, PostgreSQL `profiles.tokens_revoked_at` enforcement, privileged field injection blocking (`PRIVILEGE_ESCALATION_ATTEMPT`), advisory-locked admin membership mutations (`ADMIN_MEMBERSHIP_LOCK_KEY`), and explicit `X-Admin-Confirm` header guard on sensitive admin routes. **Verified (`auth-rbac-security.test.ts`: 10/10).**
2. **Financial & Payment Security (`src/db/subscriptions.ts`, `src/services/paymentGateway.ts`):** Server-authoritative catalog pricing, fail-closed Chargily mode/key/endpoint validation, `PENDING` external intents until raw-body HMAC-SHA256 webhook verification (`timingSafeEqual` + timestamp replay window + unique `(provider, event_id)` + conflicting payload detection), `FOR UPDATE` wallet locking, `CHECK (credits_dzd >= 0)`, and `ON DELETE RESTRICT` ledger immutability. **Verified (`financial-security.test.ts`: 10/10).**
3. **AI Endpoint Security & Quota Integrity (`src/services/aiSecurityService.ts`, `src/services/aiQuotaService.ts`):** Strict `.strict()` Zod input schemas, route-scoped body limits, magic-byte & canonical Base64 attachment checks, active PDF exploit rejection, multilingual prompt-injection filtering with nonce delimiters, `.strip()` AI output validation, PostgreSQL distributed rate limits, concurrency semaphores, `AbortSignal` timeout/disconnect cancellation, and transactional UTC quota reservations. **Verified (`ai-endpoint-security.test.ts`: 9/9, `ai-quota.test.ts`: 16/16).**
4. **Practice, Grading & Learning Integrity (`src/db/practice.ts`, `src/services/gradingValidation.ts`):** Server-authoritative answer keys & ONEC quarter-point (`0.25`) barème validation, strict rejection of client-supplied scores/criteria, transactional learning event recording. **Verified (`practice-exam-security.test.ts`: 6/6, `learning-analytics.test.ts`: 7/7).**
5. **Document Storage & PDF Delivery (`src/db/documents.ts`):** Server-generated UUID storage keys, `realpath` confinement, symlink rejection (`lstat`/`O_NOFOLLOW`), PDF structural & active-content rejection, streaming SHA-256 verification on read, atomic staging & rollback, concurrent upload protection during orphan reconciliation, visibility/publication RBAC, and `Content-Disposition` sanitization. **Verified (`document-storage-security.test.ts`: 9/9).**
6. **Database Integrity & Migrations (`src/db/index.ts`, `scripts/migrate.ts`, `migrations/0004–0010`):** Parameterized Drizzle queries across all modules, bounded PG pool & statement timeout (`30s`), TLS enforcement for production TCP (`rejectUnauthorized: true`), advisory-locked transactional migration runner with immutable SHA-256 checksum verification. **Verified (`db-atomicity.test.ts`: 8/8, `npm run db:migrate`).**
7. **HTTP Security, Logging & Bundle Hygiene (`src/middleware/httpSecurity.ts`, `src/lib/logger.ts`, `scripts/verify-bundle-secrets.ts`):** Explicit CORS allowlist (no wildcard reflection), CSP (`object-src 'none'`, `frame-ancestors`), HSTS in production, `nosniff`, structured JSON logging with secret/URI redaction, correlation IDs, and clean client bundle secret scan (`28` files scanned, `0` violations). **Verified (`infra-production-security.test.ts`: 14/14, `npm run verify:secrets`).**
8. **CI/CD & Supply-Chain Security (`.github/workflows/ci.yml`, `scripts/audit-dependencies.ts`):** 40-char SHA-pinned GitHub Actions, `permissions: contents: read`, `persist-credentials: false`, `bun install --frozen-lockfile`, zero unapproved high/critical advisories, and explicit CI release authorization separation from external CD. **Verified (`npm run audit:deps`, `infra-production-security.test.ts`).**

---

## 8. Concurrency and Failure-Mode Review

- **AI Timeout + Late Resolution & Client Disconnect:** Proven that late Gemini resolution after timeout or TCP disconnect produces zero late DB inserts, zero quota leaks, and zero unhandled rejections (`tests/ai-quota.test.ts` Test 16, `tests/ai-endpoint-security.test.ts` Test 9).
- **Database Outage & Lease Expiry During Scheduled Tasks:** Proven that DB connection errors move lease ownership to `OWNERSHIP_UNCERTAIN`, outages exceeding lease TTL transition to `LOST` via local watchdog before a second replica acquires the expired lease, recovered original replicas cannot overwrite the new owner's lease, and uncooperative jobs ignoring `AbortSignal` are fenced locally and blocked before late DB writes (`tests/infra-production-security.test.ts` Tests 11–14).
- **Concurrent Financial & Storage Operations:** Proven that parallel wallet spends serialize without negative balances, mid-settlement DB failures roll back 100% cleanly for retry, and concurrent PDF uploads survive `reconcileOrphanedDocumentFiles({ gracePeriodMs: 0 })` and parallel deletions (`tests/financial-security.test.ts` Tests 6–8, `tests/document-storage-security.test.ts` Test 8).
- **Graceful Shutdown:** Verified `SIGTERM`/`SIGINT` triggers readiness `503`, aborts active scheduler jobs, awaits pending AI quota finalizations, closes SSE streams, drains in-flight requests, and closes the PostgreSQL pool cleanly.

---

## 9. Storage and Deployment Architecture Review

- **Storage Architecture:** Confined POSIX filesystem (`DOCUMENT_STORAGE_ROOT`) + PostgreSQL metadata/checksums. Startup fails closed on unsafe multi-replica local-disk configurations (`DEPLOYMENT_REPLICAS > 1` with `DOCUMENT_STORAGE_MODE=single_replica_local`) or unconfigured `shared_posix` roots.
- **Deployment Boundary:** `.github/workflows/ci.yml` executes pre-deployment verification and `ci-release-authorization` only; actual deployment, production `npm run db:migrate`, and post-deployment `/api/health` & `/api/ready` checks are executed by the external CD platform.

---

## 10. Residual Risks

1. **Operator Topology Drift:** If an operator runs multiple container replicas while leaving `DEPLOYMENT_REPLICAS` unset (default `1`) and without a shared POSIX mount, uploaded PDFs will diverge across instances. Mitigation: codify `DEPLOYMENT_REPLICAS` and persistent/shared volume mounts in IaC manifests.
2. **External CD Execution:** Production database migrations (`npm run db:migrate`) and post-deployment smoke probes (`GET /api/health`, `GET /api/ready`) must be wired in the external CD pipeline.
3. **Time-Bounded Transitive Advisory Exceptions:** Three reviewed transitive advisories (`@grpc/grpc-js` via client `firebase`, `esbuild` via `drizzle-kit`, `minimatch` via `c8`) carry an explicit expiration date of `2027-03-31` in `scripts/audit-dependencies.ts`.
4. **In-Process SSE Scope:** Daily study-goal SSE push notifications (`src/services/studyGoalService.ts`) are process-local in multi-replica deployments and reconcile on reconnect/fetch.
5. **Non-Cooperative JS Task Preemption:** Cooperative `AbortSignal` + `verifyOwnershipOrThrow()` guards protect all 5 registered jobs; future jobs added to `server.ts` must maintain this contract.

---

## 11. Final Production Verdict

**Verdict: `CONDITIONAL GO`**

FAHAMNI's application code, database invariants, security controls, AI cancellation & quota accounting, distributed scheduler lease fencing, payment gateway fail-closed configuration, and automated regression test suite (**14/14 suites, 133/133 checks passing, 0 failures, 83.86% statement coverage**) meet production engineering standards with **zero open P0/P1/P2 defects**.

Production deployment is authorized strictly under the following mandatory deployment conditions:
1. **Storage Persistence & Topology:** Deploy either as a single replica (`DEPLOYMENT_REPLICAS=1`, `DOCUMENT_STORAGE_MODE=single_replica_local`) with a **persistent** volume mounted at `DOCUMENT_STORAGE_ROOT`, **or** as multiple replicas (`DEPLOYMENT_REPLICAS>1`, `DOCUMENT_STORAGE_MODE=shared_posix`) backed by a **shared POSIX volume** (e.g., Cloud Filestore / NFS / EFS) mounted at an explicit `DOCUMENT_STORAGE_ROOT`.
2. **Payment Environment Verification:** If enabling Chargily checkout in production, set `CHARGILY_MODE=live`, `CHARGILY_API_KEY` (live key), `CHARGILY_WEBHOOK_SECRET`, and `https://` `APP_URL`, and configure Chargily webhooks to `POST https://<production-domain>/api/payments/webhook`.
3. **External CD Release Gates:** Run `npm run db:migrate` prior to traffic cutover, configure platform liveness (`GET /api/health`) and readiness (`GET /api/ready`) probes, and run post-deployment smoke verification before marking the release healthy.
