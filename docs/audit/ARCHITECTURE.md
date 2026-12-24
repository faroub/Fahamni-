> **HISTORICAL RECORD — not current operational guidance.** This document describes the previous Express + PostgreSQL (Cloud SQL) + Vercel implementation (before the Cloudflare Pages + D1 + R2 migration) and is preserved for audit traceability. Findings/status here reflect the past and may not describe the current codebase. For the active architecture see [../ARCHITECTURE.md](../ARCHITECTURE.md); for deployment see [../DEPLOYMENT.md](../DEPLOYMENT.md).

# FAHAMNI — System Architecture & Module Inventory (PROMPT 0)

**Date:** 2026-11-30  
**Repository:** `faroub/Fahamni-`

---

## 1. High-Level System Architecture

FAHAMNI is a full-stack bilingual/trilingual (Arabic, French, English) educational platform built for Algerian BEM, BAC, and University (LMD) students. It runs as a unified Node.js / Express + React / Vite single-page application backed by Cloud SQL (PostgreSQL), Firebase Authentication, Google Gemini AI, and Chargily Pay.

```text
+-----------------------------------------------------------------------------------+
|                        Browser / AI Studio Preview Iframe                         |
|  React 19 + TypeScript + Tailwind CSS v4 + KaTeX + Firebase Auth Client SDK       |
|  src/App.tsx -> Views (12) + Components (19) + AuthContext + src/lib/api.ts       |
+-----------------------------------------+-----------------------------------------+
                                          | HTTPS / Bearer <Firebase ID Token>
                                          | X-Correlation-Id / Idempotency-Key
                                          v
+-----------------------------------------------------------------------------------+
|                       Express Application Server (server.ts)                      |
|  1. Correlation ID & Structured JSON Request Logger (src/lib/logger.ts)           |
|  2. HTTP Security Headers & CSP Middleware (src/middleware/httpSecurity.ts)       |
|  3. Strict Origin Allowlist CORS Middleware (src/middleware/httpSecurity.ts)      |
|  4. Raw-Body JSON Parser (preserves req.rawBody for /api/payments/webhook)        |
|  5. Firebase Auth & RBAC Middleware (src/middleware/auth.ts)                      |
|     - requireAuth / optionalAuth / requireAdmin / requireSensitiveAdminAction     |
+--------+------------------------+-------------------------+-----------------------+
         |                        |                         |
         v                        v                         v
+--------------------+  +-----------------------+  +--------------------------------+
|  PostgreSQL 16 DB  |  |   Google Gemini AI    |  |   External Payment Gateway     |
|  (Drizzle ORM +    |  |   (@google/genai)     |  |   (Chargily Pay V2 / HMAC)     |
|   node-postgres)   |  |  - Quota Reservation  |  |  - Hosted Checkout Creation    |
|  - 28 Tables       |  |  - Prompt Firewall    |  |  - Raw-Body HMAC-SHA256 Verify |
|  - Row Locking     |  |  - Concurrency Guard  |  |  - Atomic Ledger Settlement    |
|  - Advisory Locks  |  |  - Zod Output Schema  |  +--------------------------------+
+--------------------+  +-----------------------+
```

---

## 2. Complete Module Inventory

### 2.1 Backend Entry Point & Infrastructure (`server.ts`, `src/lib/`, `src/middleware/`)

| Module Path | Lines | Responsibility |
| :--- | :---: | :--- |
| `server.ts` | 3,900 | Monolithic Express app factory (`createApp`), 59 HTTP route handlers, SSE daily-goal stream hub, startup seeds, background scheduler registration, and graceful shutdown (`SIGTERM`/`SIGINT`). |
| `src/lib/envConfig.ts` | 312 | Startup environment variable validation (`validateStartupEnvironment`), fail-fast production secret checks, CORS origin normalization, and baseline CSP `frame-ancestors` union. |
| `src/lib/logger.ts` | 158 | `AsyncLocalStorage` request correlation ID propagation (`req_<uuid>`), structured JSON logging, and recursive redaction of secrets, Bearer tokens, and PostgreSQL URIs. |
| `src/lib/firebase-admin.ts` | 72 | Server-side Firebase Admin initialization, `verifyFirebaseIdToken` (`checkRevoked = true`, audience validation), and `revokeFirebaseUserSessions`. |
| `src/middleware/auth.ts` | 319 | `createRequireAuthMiddleware` (`requireAuth`, `optionalAuth`), email verification gate (`email_verified === true`), PostgreSQL account sync, `tokensRevokedAt` enforcement, `requireAdmin`, and `requireSensitiveAdminAction` (`X-Admin-Confirm`). |
| `src/middleware/httpSecurity.ts` | 343 | `createSecurityHeadersMiddleware` (CSP, COOP `same-origin-allow-popups`, HSTS, `nosniff`), `createCorsOriginMiddleware`, `/api/health` & `/api/ready` probes, SPA static fallback with 404 asset guard, and `createGlobalErrorHandler` (DB `503` classifier). |

### 2.2 Domain Services (`src/services/`)

| Module Path | Responsibility |
| :--- | :--- |
| `src/services/aiSecurityService.ts` | Centralized AI security controls: prompt-injection regex firewall, nonce-delimited `<UNTRUSTED_*>` wrapping, Base64 + binary magic-byte attachment validator (JPEG/PNG/WebP/GIF/PDF + active-PDF rejection), per-user & per-IP distributed PostgreSQL rate limiter, concurrency semaphore, and Zod request/response schemas. |
| `src/services/aiQuotaService.ts` | Atomic daily AI quota management (`FREE=15`, `STUDENT_PRO=100`, `PREMIUM=500`, `ADMIN=1000` or override): `reserveAiQuota`, `commitAiQuotaReservation`, `releaseAiQuotaReservation`, `reclaimAllExpiredAiReservations`, and `executeWithAiQuota`. |
| `src/services/gradingValidation.ts` | Algerian ONEC grading arithmetic validator: enforces finite scores within `[0, maxScore]`, quarter-point (`0.25`) granularity, and criteria sum consistency. |
| `src/services/paymentGateway.ts` | Chargily Pay V2 checkout client and dual-format (`signature` and timestamped `x-fahamni-signature`) HMAC-SHA256 raw-body webhook verifier. |
| `src/services/learningAnalyticsService.ts` | Pure, deterministic mathematical formulas for study minutes, UTC date keys, daily/weekly streaks, subject mastery progression, ONEC coefficient-weighted predicted BAC grade (`/20`), and mock exam statistics. |
| `src/services/studyGoalService.ts` | Server-side daily study goal evaluation, milestone recording (`daily_goal_milestones`), streak updates, and activity logging. |
| `src/services/studyCompanionService.ts` | AI Study Companion recommendation generator with deterministic fallback when AI quota is exhausted or Gemini is unconfigured. |
| `src/services/peakStudyReminderService.ts` | Analyzes historical student study timestamps to identify peak productivity windows and triggers at most 1 smart notification per student per day under `pg_advisory_xact_lock`. |
| `src/services/schedulerService.ts` | Multi-replica distributed background job coordinator backed by the `scheduler_leases` PostgreSQL table and in-process single-flight guards. |
| `src/services/tutorPdfExportService.ts` | Generates downloadable bilingual PDF study sheets from saved AI Tutor conversations using PDFKit. |
| `src/services/achievementsClientService.ts` | Frontend API wrapper for `/api/achievements`. |
| `src/services/leaderboardClientService.ts` | Frontend API wrapper for `/api/dashboard/leaderboard` and `/api/dashboard/streaks-leaderboard`. |
| `src/services/studyGoalClientService.ts` | Frontend API & SSE client wrapper for daily study goal progress, tasks, and trends. |

### 2.3 Database Repositories (`src/db/`)

| Module Path | Responsibility |
| :--- | :--- |
| `src/db/index.ts` | Singleton `pg.Pool` creation, timeout configuration, pool metrics, `checkDatabaseReadiness`, transient/exhaustion error classifier, and `closeDatabasePool`. |
| `src/db/schema.ts` | Drizzle ORM schema definitions and relations for all 28 PostgreSQL tables. |
| `src/db/drizzle.config.ts` | Drizzle Kit configuration pointing to `src/db/schema.ts`. |
| `src/db/users.ts` | User account creation/hydration (`getOrCreateUserAccount`), concurrent upsert protection, student onboarding, profile updates, first-admin bootstrap, admin user role/status updates, and `recordAuditLog`. |
| `src/db/subscriptions.ts` | Plan catalog (`FREE`, `STUDENT_PRO`, `PREMIUM`), wallet top-ups (`500`, `1000`, `2000`, `5000` DZD), atomic `WALLET_DZD` purchases, pending external checkouts, payment cancellation, and webhook settlement (`settleVerifiedPaymentEvent`). |
| `src/db/tutor.ts` | AI Tutor conversation CRUD, cursor/offset pagination, ownership checks, transactional user+assistant message persistence (`appendConversationExchange`), and message feedback. |
| `src/db/practice.ts` | Practice exercise listing (stripping `correctAnswer` pre-submission), deterministic MCQ/True-False grading, AI problem-solving grading persistence, and server-authoritative mock exam sessions (`mock_exam_sessions`, `mock_exam_grades`). |
| `src/db/progress.ts` | Single-source-of-truth learning analytics (`learning_activity_events`), subject mastery aggregation, and multi-day progress trends. |
| `src/db/dashboard.ts` | Student dashboard overview aggregation, daily study tasks CRUD, and study session logging. |
| `src/db/achievements.ts` | Deterministic achievement badge evaluation and unlock progress calculation. |
| `src/db/leaderboard.ts` | Weekly XP and active streak leaderboards (national and wilaya-filtered). |
| `src/db/exams.ts` | Official BEM/BAC/University exam archive querying, filtering, slug resolution, favorites, bookmarks, and mastery toggling. |
| `src/db/documents.ts` | Confined filesystem PDF storage (`DOCUMENT_STORAGE_ROOT`), `%PDF-` + `%%EOF` signature verification, active-content scanning, RBAC (`PUBLIC`/`AUTHENTICATED`/`PRIVATE`), atomic upload/delete, orphan file reconciliation, and `Cache-Control` streaming headers. |
| `src/db/learning.ts` | Digital courses, lessons, lesson progress completion, and study goal persistence. |
| `src/db/notifications.ts` | User notification listing, unread counts, and read status updates. |
| `src/db/admin.ts` | Administrator analytics overview, content catalog listing, and creation/updating of exams, courses, lessons, exercises, subjects, branches, and universities. |

### 2.4 Frontend Application (`src/App.tsx`, `src/views/`, `src/components/`, `src/context/`, `src/lib/`)

| Layer | Files | Responsibility |
| :--- | :--- | :--- |
| Entry & Shell | `src/main.tsx`, `src/App.tsx`, `src/types.ts`, `src/index.css` | Top-level navigation state, trilingual RTL/LTR layout switching, onboarding gate, modal orchestration, and global error/toast boundaries. |
| Context & Client Libs | `src/context/AuthContext.tsx`, `src/lib/api.ts`, `src/lib/firebase.ts`, `src/lib/i18n.ts`, `src/lib/studyProgressEvents.ts` | Firebase Google & Email authentication synchronization with `/api/me`, typed `apiFetch` client with Bearer token injection, trilingual (`ar`/`fr`/`en`) dictionary, and cross-widget study progress custom events. |
| Primary Views (12) | `DashboardView.tsx`, `ExamArchiveView.tsx`, `SideBySideViewerView.tsx`, `AITutorView.tsx`, `PracticeCenterView.tsx`, `ActiveExamSessionView.tsx`, `ProgressAnalyticsView.tsx`, `AchievementsView.tsx`, `LearningRoadmapView.tsx`, `ProfileSettingsView.tsx`, `AdminDashboardView.tsx`, `WilayaSimulatorModal.tsx` | Full student and administrator feature views. |
| Shared Components (19) | `AuthGateView.tsx`, `OnboardingView.tsx`, `Sidebar.tsx`, `TopBar.tsx`, `MathText.tsx`, `SubscriptionModal.tsx`, `StudyCompanionWidget.tsx`, `ProactiveStudyAssistant.tsx`, `DailyGoalsWidget.tsx`, `DailyStudyGoalBar.tsx`, `DailyStudyGoalModal.tsx`, `DailyGoalTrendsModal.tsx`, `DefineDailyGoalModal.tsx`, `DailyGoalReminderToast.tsx`, `DashboardBadgesWidget.tsx`, `BadgeEmblem.tsx`, `GlobalLearningStreaksWidget.tsx`, `StreakMilestoneCelebration.tsx`, `WeeklyLeaderboardCard.tsx` | Reusable UI widgets, KaTeX math renderer (`MathText`), accessible modals, and real-time progress bars. |

---

## 3. External Integrations

1. **Firebase Authentication (`firebase` + `firebase-admin`)**:
   - Client authenticates via Google OAuth popup or Email/Password using public config in `firebase-applet-config.json` (`projectId: gen-lang-client-0969593261`).
   - Backend verifies ID tokens via `adminAuth.verifyIdToken(token, true)` (`checkRevoked = true`), enforces `email_verified === true`, and cross-checks PostgreSQL `profiles.is_active` and `profiles.tokens_revoked_at`.
2. **PostgreSQL / Cloud SQL (`pg` + `drizzle-orm`)**:
   - Primary persistent store for all user profiles, academic taxonomy, exam archives, document metadata, AI tutor conversations, quota buckets, financial transactions, wallet ledger entries, and audit logs.
3. **Google Gemini API (`@google/genai`)**:
   - Invoked server-side exclusively using `process.env.GEMINI_API_KEY` (model `gemini-4-hydrogen`, or overridden via `GEMINI_MODEL`).
   - Protected by `executeWithAiQuota`, `defaultGeminiConcurrencyLimiter`, prompt-injection firewall, and strict Zod output schemas.
4. **Chargily Pay V2 (`src/services/paymentGateway.ts`)**:
   - Optional external payment processor for Algerian `EDAHABIA` and `CIB` cards.
   - Configured via paired `CHARGILY_API_KEY` and `CHARGILY_WEBHOOK_SECRET` (or generic `PAYMENT_WEBHOOK_SECRET`), settling payments exclusively via signed raw-body webhooks at `POST /api/payments/webhook`.

---

## 4. Dead Code, Duplication & Structural Observations

1. **Monolithic `server.ts` (3,900 lines / ~144 KB)**:
   - Contains all 59 route registrations, request validation schemas, startup seeding (`ensureBaselinePlatformData`), SSE stream management, and background job scheduling in one file (scheduled for modular extraction in Prompt 7).
2. **Client Service Wrapper Split**:
   - Some frontend API calls live in `src/lib/api.ts`, while others are split across `src/services/achievementsClientService.ts`, `src/services/leaderboardClientService.ts`, and `src/services/studyGoalClientService.ts`.
3. **Unused / Legacy Static Fallback Data (`src/data/curriculumData.ts`)**:
   - `src/data/curriculumData.ts` provides static curriculum constants and wilaya lists used by onboarding/simulator UI and startup seeding.
4. **Eager Frontend Bundle Imports (`src/App.tsx`)**:
   - All 12 views (including `AdminDashboardView`, `ActiveExamSessionView`, `SideBySideViewerView`, `AITutorView`) are statically imported in `src/App.tsx`, producing a single `1.64 MB` JS bundle.
