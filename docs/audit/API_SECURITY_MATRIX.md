# FAHAMNI — Complete API Endpoint Security Matrix (PROMPT 0)

**Date:** 2026-11-30  
**Total Registered HTTP Endpoints:** 59 (plus unmatched `/api/*` JSON 404 guard and SPA static fallback)

---

## 1. Authentication & Authorization Guard Legend

- **`PUBLIC_PROBE`**: Infrastructure health/readiness endpoints (`/api/health`, `/healthz`, `/api/ready`, `/api/health/ready`, `/readyz`). No user data returned.
- **`HMAC_WEBHOOK`**: `POST /api/payments/webhook`. Requires raw-body cryptographic `HMAC-SHA256` signature verification (`signature` for Chargily Pay or `x-fahamni-signature` + `x-fahamni-timestamp` within replay window).
- **`optionalAuth`**: Parses `Authorization: Bearer <token>` if provided; enforces document visibility RBAC (`PUBLIC` vs `AUTHENTICATED` vs `PRIVATE` owner/admin).
- **`requireAuth`**: Requires valid Firebase ID token (`checkRevoked = true`, matching `aud`), `email_verified === true`, active PostgreSQL profile (`is_active === true`), and `token.iat * 1000 >= profiles.tokens_revoked_at`.
- **`requireAdmin`**: Requires `requireAuth` + authoritative PostgreSQL `account.role === 'ADMIN'` and `account.isActive === true`.
- **`requireSensitiveAdminAction(ACTION)`**: Re-queries PostgreSQL to confirm the actor is still an active `ADMIN` with unrevoked tokens AND requires explicit confirmation header `X-Admin-Confirm: <ACTION>` (or `confirmAction: true`).
- **`AI_SECURITY_STACK`**: `enforceAiBodySizeLimit` + `enforceAiRateLimits` (distributed per-user & per-IP PostgreSQL rate buckets) + strict `.strict()` Zod schema + prompt-injection firewall + `executeWithAiQuota` + `defaultGeminiConcurrencyLimiter`.

---

## 2. Endpoint Security Matrix

### 2.1 Health, Readiness & Infrastructure Probes (`src/middleware/httpSecurity.ts`)

| Method | Path | Auth Guard | Input Validation | Resource Ownership / Rate Limit / Notes |
| :---: | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | `PUBLIC_PROBE` | None | Returns `200` (`alive`) or `503` (`draining` during graceful shutdown). |
| `GET` | `/healthz` | `PUBLIC_PROBE` | None | Alias for `/api/health`. |
| `GET` | `/api/ready` | `PUBLIC_PROBE` | None | Executes bounded `checkDatabaseReadiness(2500)` (`SELECT 1`); returns `200` or `503`. |
| `GET` | `/api/health/ready` | `PUBLIC_PROBE` | None | Alias for `/api/ready`. |
| `GET` | `/readyz` | `PUBLIC_PROBE` | None | Alias for `/api/ready`. |

### 2.2 Identity, Student Onboarding & Admin Bootstrap (`server.ts`)

| Method | Path | Auth Guard | Input Validation | Resource Ownership / Rate Limit / Notes |
| :---: | :--- | :--- | :--- | :--- |
| `GET` | `/api/me` | `requireAuth` | Bearer token | Returns hydrated account (`req.account`) for the authenticated `uid`. |
| `PUT` | `/api/me/onboarding` | `requireAuth` | `onboardingPayloadSchema` (`.strict()`) | Scoped to `req.account.uid`. Blocks privilege/financial fields (`role`, `creditsDzd`, `planTier`, `isActive`). |
| `PUT` | `/api/me/profile` | `requireAuth` | `profileUpdatePayloadSchema` (`.strict()`) | Scoped to `req.account.uid`. Blocks privilege escalation fields with `403 PRIVILEGE_ESCALATION_BLOCKED` + audit log. |
| `GET` | `/api/admin/bootstrap/status` | `requireAuth` | None | Returns whether first-admin bootstrap is available for `req.account.email`. |
| `POST` | `/api/admin/bootstrap` | `requireAuth` | `adminBootstrapSchema` (`bootstrapToken`) | Fail-closed: requires `ADMIN_BOOTSTRAP_EMAIL` + `ADMIN_BOOTSTRAP_TOKEN` (>= 24 chars), constant-time token comparison, and 0 existing admins (`pg_advisory_xact_lock`). |
| `GET` | `/api/catalog/taxonomy` | `requireAuth` | None | Read-only Algerian academic taxonomy (levels, years, branches, subjects, universities). |

### 2.3 Student Dashboard, Daily Goals & Leaderboards (`server.ts`)

| Method | Path | Auth Guard | Input Validation | Resource Ownership / Rate Limit / Notes |
| :---: | :--- | :--- | :--- | :--- |
| `GET` | `/api/dashboard` | `requireAuth` | None | Scoped strictly to `req.account.uid`. |
| `GET` | `/api/dashboard/daily-goal` | `requireAuth` | None | Scoped strictly to `req.account.uid`. |
| `GET` | `/api/dashboard/daily-goal/trends` | `requireAuth` | Query `days` (`7`..`90`, default `14`) | Scoped strictly to `req.account.uid`. |
| `GET` | `/api/achievements` | `requireAuth` | None | Scoped strictly to `req.account.uid`. |
| `GET` | `/api/dashboard/leaderboard` | `requireAuth` | Query `scope` (`national`/`wilaya`), `wilaya`, `limit` (`1`..`25`) | Returns anonymized public student leaderboard rankings and caller's rank. |
| `GET` | `/api/dashboard/streaks-leaderboard` | `requireAuth` | Query `limit` (`1`..`20`) | Returns active study streak leaderboard + caller's streak summary. |
| `GET` | `/api/dashboard/study-companion` | `requireAuth` + `AI_SECURITY_STACK` (on refresh) | `studyCompanionQuerySchema` (`.strict()`) | Uses cached recommendation unless `refresh=1`; reserves AI quota on live Gemini generation. |
| `PUT` | `/api/dashboard/daily-goal/config` | `requireAuth` | `dailyGoalConfigSchema` | Scoped to `req.account.uid`; broadcasts update to caller's SSE stream. |
| `GET` | `/api/dashboard/daily-goal/stream` | `requireAuth` | None | Server-Sent Events (SSE) stream scoped to `req.account.uid`; tracked in `dailyGoalStreamClients` for graceful shutdown. |
| `POST` | `/api/dashboard/study-goal/progress` | `requireAuth` | `studyGoalProgressSchema` | Scoped to `req.account.uid`; supports `Idempotency-Key` deduplication. |
| `POST` | `/api/dashboard/study-sessions` | `requireAuth` | `logStudySessionSchema` | Scoped to `req.account.uid`; logs bounded study minutes (`5`..`360`). |
| `POST` | `/api/dashboard/tasks` | `requireAuth` | `createDailyTaskSchema` | Scoped to `req.account.uid`. |
| `PATCH` | `/api/dashboard/tasks/:taskId` | `requireAuth` | `toggleDailyTaskSchema` + `taskId` int | Verifies task ownership (`profile_uid = req.account.uid`). |
| `DELETE` | `/api/dashboard/tasks/:taskId` | `requireAuth` | `taskId` positive int | Verifies task ownership (`profile_uid = req.account.uid`). |

### 2.4 Exam Archive & PDF Delivery (`server.ts`)

| Method | Path | Auth Guard | Input Validation | Resource Ownership / Rate Limit / Notes |
| :---: | :--- | :--- | :--- | :--- |
| `GET` | `/api/exams` | `requireAuth` | Query filters (`program`, `year`, `subjectId`, `branchId`, `universityId`, `search`) | Lists `PUBLISHED` exams only for students. |
| `GET` | `/api/exams/:examKey` | `requireAuth` | `examKey` (ID or slug) | Students can only access `PUBLISHED` exams; admins can view drafts. |
| `POST` | `/api/exams/:examId/favorite` | `requireAuth` | `examId` positive int | Scoped to `req.account.uid`; verifies exam is published. |
| `POST` | `/api/exams/:examId/bookmark` | `requireAuth` | `examId` positive int | Scoped to `req.account.uid`; verifies exam is published. |
| `POST` | `/api/exams/:examId/master` | `requireAuth` | `examId` positive int | Scoped to `req.account.uid`; records single-source-of-truth activity event. |
| `GET` | `/api/exams/:examKey/pdf` | `requireAuth` | `examKey`, query `type` (`subject`/`solution`), `download` | Enforces published exam check + document RBAC, confined path resolution, `%PDF-` signature check, and safe `Content-Disposition`. |
| `GET` | `/api/documents/:docId` | `optionalAuth` | `docId` positive int, query `download` | Enforces `PUBLIC` (anyone), `AUTHENTICATED` (signed-in active user), and `PRIVATE` (uploader or `ADMIN` only; sets `Cache-Control: no-store`). |

### 2.5 Administrator Content, Document & User Management (`server.ts`)

| Method | Path | Auth Guard | Input Validation | Resource Ownership / Rate Limit / Notes |
| :---: | :--- | :--- | :--- | :--- |
| `POST` | `/api/admin/exams/:examId/upload-pdf` | `requireAuth`, `requireAdmin`, `requireSensitiveAdminAction('ADMIN_UPLOAD_EXAM_PDF')` | `adminPdfUploadSchema` (15 MB max decoded PDF) | Validates `%PDF-` header, `%%EOF` trailer, active-content blocklist, confined disk write, transactional DB link, and audit log. |
| `GET` | `/api/admin/documents` | `requireAuth`, `requireAdmin` | None | Lists managed PDF documents for administrators. |
| `POST` | `/api/admin/documents/reconcile` | `requireAuth`, `requireAdmin`, `requireSensitiveAdminAction('ADMIN_RECONCILE_DOCUMENTS')` | None | Reconciles orphaned PDF files in `DOCUMENT_STORAGE_ROOT` and records audit log. |
| `DELETE` | `/api/admin/documents/:docId` | `requireAuth`, `requireAdmin`, `requireSensitiveAdminAction('ADMIN_DELETE_DOCUMENT')` | `docId` positive int | Unlinks exam references transactionally, removes disk file, and records audit log. |
| `GET` | `/api/admin/overview` | `requireAuth`, `requireAdmin` | None | Returns platform-wide admin analytics and audit logs. |
| `PATCH` | `/api/admin/users/:uid` | `requireAuth`, `requireAdmin`, `requireSensitiveAdminAction('ADMIN_UPDATE_USER_ACCOUNT')` | `adminUserPatchSchema` (`.strict()`) | Prevents self-demotion/deactivation and blocks removing the last active `ADMIN`; sets `tokens_revoked_at` and revokes Firebase refresh tokens on demotion/deactivation. |
| `GET` | `/api/admin/users/:uid/ai-quota-override` | `requireAuth`, `requireAdmin` | `uid` param | Reads target user's AI quota override and live usage. |
| `PUT` | `/api/admin/users/:uid/ai-quota-override` | `requireAuth`, `requireAdmin`, `requireSensitiveAdminAction('ADMIN_UPDATE_AI_QUOTA_OVERRIDE')` | `adminAiQuotaOverrideSchema` (`.strict()`) | Upserts or clears administrative AI quota exception with audit log. |
| `GET` | `/api/admin/content` | `requireAuth`, `requireAdmin` | None | Lists all exams, courses, lessons, exercises, subjects, branches, and universities. |
| `POST` | `/api/admin/exams` | `requireAuth`, `requireAdmin` | `adminCreateExamSchema` | Creates exam archive entry and records audit log. |
| `PATCH` | `/api/admin/exams/:examId` | `requireAuth`, `requireAdmin` | `adminUpdateExamStatusSchema` | Updates exam publication/verification status and records audit log. |
| `POST` | `/api/admin/courses` | `requireAuth`, `requireAdmin` | `adminCreateCourseSchema` | Creates course and records audit log. |
| `POST` | `/api/admin/lessons` | `requireAuth`, `requireAdmin` | `adminCreateLessonSchema` | Creates lesson and records audit log. |
| `POST` | `/api/admin/exercises` | `requireAuth`, `requireAdmin` | `adminCreateExerciseSchema` | Creates practice exercise and records audit log. |
| `POST` | `/api/admin/subjects` | `requireAuth`, `requireAdmin` | `adminCreateSubjectSchema` | Creates subject and records audit log. |
| `POST` | `/api/admin/branches` | `requireAuth`, `requireAdmin` | `adminCreateBranchSchema` | Creates academic branch and records audit log. |
| `POST` | `/api/admin/universities` | `requireAuth`, `requireAdmin` | `adminCreateUniversitySchema` | Creates university and records audit log. |

### 2.6 AI Tutor Conversations & Multimodal Solving (`server.ts`)

| Method | Path | Auth Guard | Input Validation | Resource Ownership / Rate Limit / Notes |
| :---: | :--- | :--- | :--- | :--- |
| `GET` | `/api/tutor/usage` | `requireAuth` | None | Returns caller's live UTC daily AI quota usage (`getCentralizedDailyAiUsage`). |
| `GET` | `/api/tutor/conversations` | `requireAuth` | Query `limit`, `offset`, `cursorUpdatedAt`, `cursorId`, `savedOnly`, `subject`, `search` | Lists only conversations where `profile_uid = req.account.uid` (max 50 per page). |
| `POST` | `/api/tutor/conversations` | `requireAuth` | `createConversationSchema` | Enforces max 200 conversations per user (`MAX_CONVERSATIONS_PER_USER`). |
| `GET` | `/api/tutor/conversations/:id` | `requireAuth` | `id` int, query `limit`, `beforeMessageId` | Enforces ownership (`profile_uid = req.account.uid`, returns `404` otherwise); paginated messages. |
| `GET` | `/api/tutor/conversations/:id/export-pdf` | `requireAuth` | `id` positive int | Enforces conversation ownership; generates PDF study sheet (`Cache-Control: private, no-store`). |
| `PATCH` | `/api/tutor/conversations/:id` | `requireAuth` | `updateConversationSchema` | Enforces conversation ownership (`404` if unauthorized). |
| `DELETE` | `/api/tutor/conversations/:id` | `requireAuth` | `id` positive int | Enforces conversation ownership (`404` if unauthorized). |
| `POST` | `/api/tutor/messages/:messageId/feedback` | `requireAuth` | `messageFeedbackSchema` (`rating: 1 \| -1`) | Joins `ai_messages -> ai_conversations` to verify `profile_uid = req.account.uid`. |
| `POST` | `/api/tutor/solve` | `requireAuth` + `AI_SECURITY_STACK` | `tutorSolveRequestSchema` (`.strict()`, 12 MB body cap) | Verifies conversation ownership & message cap (`200`) before Gemini call; validates image/PDF magic bytes; reserves AI quota; persists user+assistant exchange transactionally. |
| `POST` | `/api/tutor/generate-artifact` | `requireAuth` + `AI_SECURITY_STACK` | `tutorGenerateArtifactRequestSchema` (`.strict()`, 64 KB body cap) | Verifies conversation ownership; validates output schema (`QUIZ`, `STUDY_PLAN`, `REVISION_SCHEDULE`); persists exchange transactionally. |

### 2.7 Practice Center, Mock Exams & AI Grading (`server.ts`)

| Method | Path | Auth Guard | Input Validation | Resource Ownership / Rate Limit / Notes |
| :---: | :--- | :--- | :--- | :--- |
| `GET` | `/api/practice/exercises` | `requireAuth` | Query `type`, `subjectId` | Returns published exercises with `correctAnswer`, `explanationJson`, and `trapTip` stripped. |
| `GET` | `/api/practice/exercises/:exerciseId` | `requireAuth` | `exerciseId` positive int | Returns published exercise with `correctAnswer` stripped. |
| `POST` | `/api/practice/submit-answer` | `requireAuth` + `AI_SECURITY_STACK` (for `PROBLEM_SOLVING`) | `practiceSubmitAnswerRequestSchema` (`.strict()`, rejects client score fields) | Grades MCQ/True-False deterministically; grades `PROBLEM_SOLVING` via Gemini within `[0, authoritativeMaxPoints]` (`0.25` increments). |
| `POST` | `/api/practice/hint` | `requireAuth` + `AI_SECURITY_STACK` | `practiceHintRequestSchema` (`.strict()`, 64 KB body cap) | Resolves published exercise prompt server-side without exposing `correctAnswer`. |
| `POST` | `/api/practice/mock-sessions` | `requireAuth` | `createMockSessionSchema` (`.strict()`) | Creates server-authoritative `IN_PROGRESS` mock exam session for `req.account.uid`. |
| `PATCH` | `/api/practice/mock-sessions/:sessionId/sujet` | `requireAuth` | `updateMockSessionSujetSchema` (`.strict()`) | Verifies session ownership and `IN_PROGRESS` state; clears grades from previous sujet. |
| `POST` | `/api/practice/mock-attempts` | `requireAuth` | `recordMockAttemptSchema` (`.strict()`, rejects client `score`/`maxScore`) | Computes total score from server-stored `mock_exam_grades` and elapsed time from `started_at`; transitions session to `SUBMITTED` atomically. |
| `POST` | `/api/exam/grade` | `requireAuth` + `AI_SECURITY_STACK` | `examGradeRequestSchema` (`.strict()`, 8 MB body cap, rejects client `baremePts`/`score`) | Resolves authoritative ONEC exercise rubric & `maxScore` server-side; validates image magic bytes; validates `0.25`-pt criteria sum; records grade in `mock_exam_grades`. |

### 2.8 Learning Workspace, Progress Analytics, Subscriptions, Payments & Notifications (`server.ts`)

| Method | Path | Auth Guard | Input Validation | Resource Ownership / Rate Limit / Notes |
| :---: | :--- | :--- | :--- | :--- |
| `GET` | `/api/progress/analytics` | `requireAuth` | None | Single-source-of-truth analytics scoped to `req.account.uid`. |
| `GET` | `/api/learning/workspace` | `requireAuth` | None | Published courses, lessons, and caller's progress scoped to `req.account.uid`. |
| `POST` | `/api/learning/lessons/:lessonId/progress` | `requireAuth` | `lessonProgressSchema` | Verifies lesson is published; records progress & activity event for `req.account.uid`. |
| `PUT` | `/api/learning/goals` | `requireAuth` | `studyGoalsSchema` | Updates caller's `dailyGoalMinutes` and `targetGrade`. |
| `GET` | `/api/subscriptions/me` | `requireAuth` | None | Returns caller's active subscription, pending payments, wallet ledger, and server entitlements. |
| `POST` | `/api/subscriptions/change-plan` | `requireAuth` | `changePlanSchema` (`.strict()`, rejects client price/status overrides) | Uses catalog prices only; `WALLET_DZD` debits settled balance atomically under `FOR UPDATE`; external methods create `PENDING_PAYMENT` / `PENDING` records (`202`). |
| `POST` | `/api/subscriptions/topup` | `requireAuth` | `walletTopUpSchema` (`.strict()`, allowed packs `500/1000/2000/5000` DZD) | Always creates `PENDING` payment (`202`); never credits wallet until verified webhook settlement. |
| `POST` | `/api/subscriptions/payments/:referenceCode/cancel` | `requireAuth` | `referenceCode` param | Cancels caller's own `PENDING` payment under row lock. |
| `POST` | `/api/payments/webhook` | `HMAC_WEBHOOK` | `verifyAndParsePaymentWebhook` (raw body HMAC + Zod schema) | Atomically settles verified `COMPLETED`/`FAILED`/`CANCELLED` payment events in `settleVerifiedPaymentEvent`. |
| `GET` | `/api/notifications` | `requireAuth` | Query `tzOffsetMinutes` | Scoped to `req.account.uid`. |
| `GET` | `/api/notifications/peak-window` | `requireAuth` | Query `tzOffsetMinutes` | Scoped to `req.account.uid`. |
| `POST` | `/api/notifications/evaluate-smart` | `requireAuth` | `evaluateSmartReminderSchema` | Scoped to `req.account.uid`; uses `pg_advisory_xact_lock` for daily deduplication. |
| `POST` | `/api/notifications/:id/read` | `requireAuth` | `id` positive int | Verifies notification belongs to `req.account.uid`. |
| `POST` | `/api/notifications/read-all` | `requireAuth` | None | Marks all notifications read for `req.account.uid`. |
