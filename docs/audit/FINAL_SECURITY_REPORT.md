# FAHAMNI — Final Application & Infrastructure Security Report

> [!NOTE]
> **Historical Audit Evidence (Prompt 9 — 2026-11-30)**: This report documents historical security posture findings. For active QA and security test results, see [`docs/TESTING.md`](file:///home/faroub/Documents/Projects/Fahamni-/docs/TESTING.md) and [`coverage/qa-report.json`](file:///home/faroub/Documents/Projects/Fahamni-/coverage/qa-report.json).

**Historical Date:** 2026-11-30  
**Repository:** `faroub/Fahamni-`  
**Security Posture Verdict:** **PRODUCTION-READY** (`0 P0`, `0 P1`, `0 P2`, `0 P3` unresolved findings)

---

## 1. Executive Summary

A full-stack engineering remediation and security audit (`PROMPT 0` through `PROMPT 9`) was executed across the FAHAMNI platform (Algerian BAC, BEM & University AI Learning Platform). Every identified finding across CI/CD supply chain, HTTP/Auth/RBAC security, distributed infrastructure reliability, Chargily DZD payment settlement, AI quota/grading atomicity, PostgreSQL schema integrity, backend modularity, and frontend performance has been remediated and verified with automated exploit-oriented and concurrency regression tests.

---

## 2. Security Controls Verified by Domain

### 2.1 Authentication, Authorization & Privilege Escalation Protection
- **Firebase ID Token Verification (`src/middleware/auth.ts`):**
  - Verifies cryptographic signature, expiration, audience/issuer, and revocation (`checkRevoked: true`).
  - Rejects unverified emails (`403 EMAIL_NOT_VERIFIED`) and deactivated accounts (`403 ACCOUNT_DEACTIVATED`).
- **Role-Based Access Control (RBAC) & Mass-Assignment Prevention:**
  - Server-authoritative roles (`STUDENT`, `TEACHER`, `ADMIN`) loaded from PostgreSQL `users.role`.
  - `PUT /api/me/profile` and `POST /api/me/onboarding` explicitly detect and reject client-supplied privileged fields (`role`, `planTier`, `creditsDzd`, `isActive`, `uid`, `email`) with `403 PRIVILEGED_FIELD_REJECTED` and write an immutable security audit event to `admin_audit_logs`.
- **Hardened First-Admin Bootstrap (`POST /api/admin/bootstrap`):**
  - Protected by PostgreSQL distributed sliding-window rate limits (`5 req / 15 min` per UID, `10 req / 15 min` per IP) via `enforceAdminBootstrapRateLimits()`.
  - Uses constant-time `crypto.timingSafeEqual` secret comparison and `pg_advisory_xact_lock` inside a serializable transaction so only the first administrator can ever bootstrap when `ADMIN_COUNT = 0`.

### 2.2 HTTP Security, CSP, CORS & DoS Protection
- **Content Security Policy (`src/middleware/httpSecurity.ts`):**
  - Production `documentCsp` removes `'unsafe-eval'` from `script-src` while preserving Firebase Auth popups/frames and AI Studio preview embedding (`frame-ancestors 'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com https://localhost.corp.google.com:26001`).
  - Sensitive API responses attach `Cache-Control: no-store` and strict `default-src 'none'; frame-ancestors 'none'` API CSP headers.
- **Route-Scoped Body Size Limits (`server.ts`):**
  - Global JSON body parser is restricted to `DEFAULT_API_JSON_BODY_LIMIT = '256kb'`, preventing memory-exhaustion DoS on standard endpoints.
  - `14mb` JSON parsing (`largeJsonParser`) is scoped exclusively to multimodal/PDF upload routes (`POST /api/admin/exams/:examId/upload-pdf`, `POST /api/tutor/solve`, `POST /api/exam/grade`).
- **PDF Streaming & Path Traversal Prevention (`src/services/documentStorageService.ts`):**
  - Enforces `%PDF-` magic header validation, blocks `/JavaScript` / `/JS` / `/Launch` / `/EmbeddedFiles` tokens, enforces canonical path containment inside `storage/documents/`, and serves files with `Content-Type: application/pdf` and `X-Content-Type-Options: nosniff`.

### 2.3 Financial & Payment Integrity (Chargily Pay V2 & DZD Wallet)
- **Webhook Authenticity & Replay/Conflict Defense (`src/services/paymentGateway.ts`, `src/db/subscriptions.ts`):**
  - Verifies HMAC-SHA256 signature over raw request bytes using `crypto.timingSafeEqual` and enforces a 300-second replay window.
  - Deduplicates webhook deliveries via `(provider, event_id)` unique index and detects conflicting payload replays (`CONFLICTING_EVENT_PAYLOAD` -> `409 Conflict`).
  - Verifies currency (`DZD`), exact expected amount (`amountDzd === payment.amountDzd`), and checkout session binding before settling.
- **Atomic Wallet & Subscription Settlement:**
  - `purchaseSubscriptionWithWallet()` locks `student_profiles` `FOR UPDATE` and prevents double-spend under parallel concurrency (`credits_dzd >= 0` enforced by PostgreSQL `CHECK` constraint).
  - Outbound Chargily checkout requests enforce a 10-second `AbortController` timeout (`EXTERNAL_CHECKOUT_TIMEOUT_MS = 10_000`).
  - Abandoned pending payments and `PENDING_PAYMENT` subscriptions are automatically expired by `expireStalePendingPayments()`.

### 2.4 AI Security, Server-Authoritative Grading & Quota Atomicity
- **Prompt-Injection Defense & Structured Output Validation (`src/services/aiSecurityService.ts`):**
  - Delimits untrusted student inputs inside `<student_input_untrusted>` tags with explicit system instructions forbidding role or score overrides.
  - Validates all Gemini responses with strict Zod schemas and clamps question points to `[0, maxPoints]`.
- **Transactional Coupling of AI Quota & Persistence (`FINDING-P1-05`):**
  - All post-Gemini persistence steps (`appendConversationExchange`, `gradeAndPersistExerciseAnswer`, `upsertMockExamSessionGrade`) run inside `executeWithAiQuota.run`. If any database write fails, the quota reservation is automatically released (`RELEASED`) rather than consumed.

### 2.5 Software Supply-Chain & Secret Hygiene
- **Immutable CI Actions & Automated Dependency Gate:**
  - All GitHub Actions in `.github/workflows/ci.yml` are pinned to verified 40-char commit SHAs under `permissions: contents: read`.
  - `npm run audit:deps` enforces zero unreviewed `high` or `critical` vulnerabilities (`blockedCount: 0`).
  - `npm run verify:secrets` scans all built client assets in `dist/` (`28` files scanned, `0` leaked server secrets or private keys).
