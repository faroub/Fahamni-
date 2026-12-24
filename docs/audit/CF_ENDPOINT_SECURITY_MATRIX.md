# Cloudflare Pages Functions — Endpoint Security Matrix

Audit date: 2026-12-24
Scope: `functions/api/**`, `functions/_middleware.ts`, `functions/api/_shared.ts`
Legend: **Auth** = required authentication level; **Own** = resource ownership enforced; **Fixed** = remediated during this audit.

## Cross-cutting controls

- **Authentication**: Firebase ID token verified with RS256 (signature verified before claims), `aud`/`iss`/`exp`/`iat`/`auth_time`/`email_verified` validated (`_shared.ts:verifyFirebaseIdToken`). Bearer token length capped at 8192.
- **Admin authorization**: `requireAdmin()` (`_shared.ts`) loads the caller's profile from D1 and checks `role === 'ADMIN'` and `isActive`. No longer relies on unverified token claims (the JWT did not carry `role`).
- **Deactivation/revocation**: `authenticateRequestWithDb()` checks `isActive` and `tokensRevokedAt` vs `iat`. **Gap**: most routes still use `authenticateRequest()`; only a subset enforce DB state (see residual risks).
- **CORS** (`_middleware.ts`): allowlist of origins, credentialed echo only for allowed origins, `X-Content-Type-Options: nosniff`, `Vary: Origin`. No CSP/HSTS at this layer (deployment headers assumed).
- **Body parsing**: `parseJsonBody` enforces `application/json` and valid JSON. Raw-body size limits are enforced per-route where large uploads exist (base64 length caps).

## Endpoint matrix

### Public / health
| Endpoint | Method | Auth | Notes |
|---|---|---|---|
| `/api/health` | GET/HEAD | none | Liveness only, no sensitive data. |

### Catalog / reference data (authenticated)
| Endpoint | Method | Auth | Own | Notes |
|---|---|---|---|---|
| `/api/catalog/taxonomy` | GET | user | — | Returns all reference rows (levels, years, branches, subjects, universities, faculties, departments). No pagination — accepted reference-data size. |
| `/api/me` | GET | user | own | Returns own profile + student profile. |
| `/api/me/profile` | PUT | user | own | Whitelisted fields; no mass assignment. Numeric fields not range-validated (low risk). |
| `/api/me/onboarding` | PUT | user | own | Whitelisted fields; creates/updates own student profile. |
| `/api/dashboard` | GET | user | own | Own profile/stats only. |
| `/api/achievements` | GET | user | — | Empty stub. |
| `/api/dashboard/leaderboard`, `/streaks-leaderboard` | GET | user | — | Empty stubs. |
| `/api/dashboard/daily-goal`, `/trends` | GET | user | — | Empty stubs. |
| `/api/dashboard/daily-goal/stream` | GET | user | — | Empty SSE stub. |
| `/api/learning/workspace` | GET | user | — | Empty stub. |
| `/api/notifications` | GET | user | — | Empty stub (read-all/read-one operate on real rows). |

### Exams (authenticated)
| Endpoint | Method | Auth | Own | Notes |
|---|---|---|---|---|
| `/api/exams` | GET | user | — | Published exams only; returns full rows incl. `contentJson`. **Review**: `contentJson` may contain answer keys — confirm product intent. No pagination (bounded by published set). |
| `/api/exams/:slug` | GET | user | — | Returns full exam incl. `contentJson` for any slug (no publication filter). **Review**: unpublised/DRAFT exams may be readable if slug known. |
| `/api/exams/:examId/favorite` | POST | user | own | **FIXED**: now scopes by `profile_uid + item_type + item_id` (previously toggled the first favorite regardless of item). |
| `/api/exams/:examId/bookmark` | POST | user | own | Scoped by owner + item (already correct). |
| `/api/exams/:examId/master` | POST | user | own | **FIXED**: previously updated/created progress matching `exam_id` only, affecting all users. Now scoped to caller. |
| `/api/exams/custom-upload` | POST | user | own | **FIXED**: now enforces base64 size cap, validates PDF, actually stores sujet/solution PDFs in R2 + `documents`, links them, and rolls back on failure (previously silently dropped PDFs, unbounded input). |

### Practice / mock exams (authenticated)
| Endpoint | Method | Auth | Own | Notes |
|---|---|---|---|---|
| `/api/practice/exercises` | GET | user | — | **FIXED**: projection excludes `correct_answer`/`explanation_json`/`trap_tip` (answer-key leak). |
| `/api/practice/exercises/:exerciseId` | GET | user | — | **FIXED**: same projection sanitization. |
| `/api/practice/submit-answer` | POST | user | own | **FIXED**: now scopes progress lookup by `profile_uid + exam_id` and validates integer `exerciseId` (previously returned any user's progress for an exam id). |
| `/api/practice/mock-sessions` | POST | user | own | Creates own session. `plannedDurationSeconds` not range-validated (low). |
| `/api/practice/mock-sessions/:sessionId` | GET | user | own | Ownership check present. |
| `/api/practice/mock-sessions/:sessionId/sujet` | PATCH | user | own | Ownership check present; `sujetNumber` validated to 1–2. |

### Tutor / AI (authenticated)
| Endpoint | Method | Auth | Own | Notes |
|---|---|---|---|---|
| `/api/tutor/conversations` | GET/POST | user | own | Lists/creates own conversations. |
| `/api/tutor/conversations/:id` | GET/PATCH/DELETE | user | own | Ownership checks present on all verbs. |
| `/api/tutor/conversations/:id/messages` | GET | user | own | Ownership check present. (No POST handler on this route; message creation is not exposed here.) |
| `/api/tutor/messages/:messageId/feedback` | POST | user | own | Resolves message → conversation and enforces owner. |
| `/api/tutor/usage` | GET | user | own | Own conversation count only. |

### Subscriptions / payments (authenticated)
| Endpoint | Method | Auth | Own | Notes |
|---|---|---|---|---|
| `/api/subscriptions/me` | GET | user | own | Own subscription or FREE default. |
| `/api/subscriptions/topup` | POST | user | own | Idempotent replay for existing PENDING top-up (fixed earlier). |
| `/api/subscriptions/change-plan` | POST | user | own | Creates PENDING payment, idempotent replay, returns 202 (fixed earlier). |
| `/api/subscriptions/payments/:referenceCode/cancel` | POST | user | own | Ownership check; only PENDING cancellable. Not idempotent on repeat (re-returns ok) — low risk. No audit log. |
| `/api/payments/webhook` | POST | signature | n/a | Verified gateway signature; event replay protection; conditional PENDING→COMPLETED; ledger insert in transaction; all statuses transactional (fixed earlier). |

### Notifications (authenticated)
| Endpoint | Method | Auth | Own | Notes |
|---|---|---|---|---|
| `/api/notifications/:id/read` | POST | user | own | Ownership check present. |
| `/api/notifications/read-all` | POST | user | own | Scoped to caller. |
| `/api/notifications/evaluate-smart` | POST | user | — | **FIXED**: bounds `tzOffsetMinutes` (−720…840). |
| `/api/notifications/peak-window` | GET | user | — | Stub. |

### Learning / dashboard (authenticated)
| Endpoint | Method | Auth | Own | Notes |
|---|---|---|---|---|
| `/api/learning/goals` | PUT | user | own | Scoped to own profile; values not range-validated (low). |
| `/api/learning/lessons/:lessonId/progress` | POST | user | own | Validates status/minutes (0–60), inserts own activity event. |
| `/api/dashboard/study-sessions` | POST | user | own | Duration 1–1440, label required, idempotency key. |
| `/api/dashboard/study-goal/progress` | POST | user | own | **FIXED**: validates `activityType` enum and integer `durationMinutes` 1–1440 (previously unvalidated). |
| `/api/dashboard/tasks` | GET/POST | user | own | POST creates own task; `title`/category not validated (low). |
| `/api/dashboard/tasks/:taskId` | PATCH/DELETE | user | own | Ownership checks present. |
| `/api/dashboard/daily-goal/config` | PUT | user | own | **FIXED**: validates `goalType` enum and `targetMinutes`/`targetExercises` ranges (previously unvalidated). |
| `/api/progress/analytics` | GET | user | own | Scoped to caller; returns one progress row (correctness, not security). |

### Telemetry (authenticated)
| Endpoint | Method | Auth | Own | Notes |
|---|---|---|---|---|
| `/api/telemetry/performance` | POST | user | — | **FIXED**: caps metrics at 50 (413), validates names/finite values. Previously unbounded → resource exhaustion. |

### Admin (ADMIN role, DB-verified via `requireAdmin`)
| Endpoint | Method | Auth | Notes |
|---|---|---|---|
| `/api/admin/bootstrap/status` | GET | user | Own status only (not admin-gated by design). |
| `/api/admin/overview` | GET | **ADMIN** | **FIXED**: was missing admin check (any user could read counts). |
| `/api/admin/db-status` | GET | **ADMIN** | **FIXED**: was missing admin check. |
| `/api/admin/tables` | GET | **ADMIN** | **FIXED**: was missing admin check. |
| `/api/admin/content` | GET | **ADMIN** | **FIXED**: was missing admin check. |
| `/api/admin/subscriptions` | GET | **ADMIN** | **FIXED**: was missing admin check (exposed all subscriptions). |
| `/api/admin/users/:uid` | PATCH | ADMIN | **FIXED**: DB-verified admin; added audit log; prevents removing the last active admin. (Note: writes `planTier` to `profiles`, which has no such column — pre-existing bug; verify schema/target table.) |
| `/api/admin/users/:uid/ai-quota-override` | GET/PUT | ADMIN | DB-verified admin; validated limit/date/reason; audit log. |
| `/api/admin/branches`, `courses`, `exercises`, `lessons`, `subjects`, `universities` | POST | ADMIN | DB-verified admin; required fields; no audit logs (accepted). |
| `/api/admin/exams/:examId` | PATCH | ADMIN | DB-verified admin; `publicationStatus`/`verificationStatus` not enum-validated (low). |
| `/api/admin/exams/:examId/upload-pdf` | POST | ADMIN | **FIXED**: DB-verified admin; validates `target`/`visibility`; caps base64 size (413); PDF magic + round-trip checks; R2 verify/cleanup; idempotency. |
| `/api/admin/exams/sync-manifest` | POST | ADMIN | DB-verified admin; stub (no-op). |
| `/api/admin/documents` | GET | ADMIN | DB-verified admin; returns all documents, no pagination. |
| `/api/admin/documents/:docId` | DELETE | ADMIN | DB-verified admin; deletes metadata then R2 (orphan on R2 failure, reconciled); no explicit confirmation (reconcile requires it). |
| `/api/admin/documents/reconcile` | POST | ADMIN | DB-verified admin; dry-run default; destructive requires `x-admin-confirm` or `confirm:true`; bounded batches; audit. |

## Residual risks / follow-ups
1. **Deactivation/revocation not enforced on all routes**: most handlers call `authenticateRequest()` (JWT only) rather than `authenticateRequestWithDb()`. Wire DB-state checks for high-risk routes (profile, subscriptions, tutor writes) or add per-route enforcement.
2. **`/api/exams` and `/api/exams/:slug` return `contentJson`**: confirm whether it contains answer keys; if so, sanitize or gate by role/publication.
3. **`/api/exams/:slug` has no publication filter**: a known slug may return DRAFT/ARCHIVED exams. Add a PUBLISHED (or owner/admin) check.
4. **`/api/admin/users/:uid` writes `planTier` to `profiles`**, which has no `planTier` column — the update will fail at runtime. Correct the target table/column.
5. **Pagination**: admin document/subscription list endpoints return all rows; add caps/limits for large tenants.
6. **Rate limiting**: no per-route WAF/rate-limit logic in Functions; rely on Cloudflare rate limiting/WAF at the edge.
7. **Security headers**: CSP, HSTS, `X-Frame-Options`/frame-ancestors are not set in `_middleware.ts`; add at the edge/Workers layer.

## Regression tests
- `tests/cloudflare-authz-regression.test.ts` — 24 assertions covering owner-scoped queries for `master`, `submit-answer`, `favorite`, `requireAdmin` (non-admin/inactive), `upload-pdf` target/visibility validation, and telemetry metrics cap.
- `tests/cloudflare-upload-r2-failure.test.ts` — drives the real `upload-pdf` handler with a verified RS256 admin token and a mock D1 (positional rows) plus an R2 bucket that fails on `put`; asserts `500 STORAGE_UPLOAD_FAILED` with no `documents` insert and no exam update (put precedes metadata insert), and that a failed `documents` insert deletes the R2 object and writes no exam link (`DB_INSERT_FAILED`). Guards the R2-failure/no-misleading-metadata invariant at the route level.