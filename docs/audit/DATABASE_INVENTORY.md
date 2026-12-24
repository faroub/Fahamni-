> **HISTORICAL RECORD — not current operational guidance.** This document describes the previous Express + PostgreSQL (Cloud SQL) + Vercel data layer and is preserved for audit traceability. The active D1 schema is `src/db/schema.d1.ts`; see [../ARCHITECTURE.md](../ARCHITECTURE.md) and [../DEPLOYMENT.md](../DEPLOYMENT.md).

# FAHAMNI — Database Schema, Constraints, Indexes & Migrations Inventory (PROMPT 0)

**Date:** 2026-11-30  
**ORM & Driver:** Drizzle ORM (`0.45.4`) + `node-postgres` (`pg@8.23.1`)  
**Schema Source of Truth:** `src/db/schema.ts` (28 tables)  
**Incremental SQL Migrations:** `migrations/0004_*.sql` through `migrations/0009_*.sql`

---

## 1. Table Inventory (28 Tables)

### 1.1 Identity & Governance

| Table | Primary Key | Foreign Keys (`ON DELETE`) | Unique & Lookup Indexes | Check Constraints |
| :--- | :--- | :--- | :--- | :--- |
| `profiles` | `uid` (`text`) | — | `email` (`UNIQUE`), `profiles_email_lower_uidx` (`lower(email)`), `profiles_role_idx` (`role`) | `profiles_valid_role` (`role IN ('STUDENT', 'ADMIN')`) |
| `student_profiles` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `profile_uid` (`UNIQUE`), `student_profiles_level_idx`, `student_profiles_wilaya_idx` | `student_profiles_credits_non_negative` (`credits_dzd >= 0`), `student_profiles_streak_non_negative` (`study_streak_days >= 0`), `student_profiles_daily_goal_positive` (`daily_goal_minutes > 0`) |
| `audit_logs` | `id` (`serial`) | `actor_uid -> profiles.uid (SET NULL)` | `audit_logs_actor_idx`, `audit_logs_created_idx` | — |
| `notifications` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `notifications_profile_idx`, `notifications_unread_idx` (`profile_uid, is_read`) | — |

### 1.2 Algerian Academic Taxonomy

| Table | Primary Key | Foreign Keys (`ON DELETE`) | Unique & Lookup Indexes | Check Constraints |
| :--- | :--- | :--- | :--- | :--- |
| `education_levels` | `id` (`serial`) | — | `code` (`UNIQUE`) | — |
| `academic_years` | `id` (`serial`) | `level_id -> education_levels.id (CASCADE)` | `academic_years_level_code_uidx` (`level_id, code`) | — |
| `branches` | `id` (`serial`) | `level_id -> education_levels.id (CASCADE)` | `code` (`UNIQUE`), `branches_level_idx` (`level_id`) | — |
| `subjects` | `id` (`serial`) | `branch_id -> branches.id (SET NULL)` | `code` (`UNIQUE`), `subjects_branch_idx` (`branch_id`) | — |
| `universities` | `id` (`serial`) | — | `code` (`UNIQUE`) | — |
| `faculties` | `id` (`serial`) | `university_id -> universities.id (CASCADE)` | `faculties_univ_code_uidx` (`university_id, code`) | — |
| `departments` | `id` (`serial`) | `faculty_id -> faculties.id (CASCADE)` | `departments_fac_code_uidx` (`faculty_id, code`) | — |

### 1.3 Documents & Exam Archive

| Table | Primary Key | Foreign Keys (`ON DELETE`) | Unique & Lookup Indexes | Check Constraints |
| :--- | :--- | :--- | :--- | :--- |
| `documents` | `id` (`serial`) | `uploaded_by_uid -> profiles.uid (SET NULL)` | `storage_key` (`UNIQUE`), `documents_uploader_idx`, `documents_uploader_idempotency_uidx` (`uploaded_by_uid, idempotency_key WHERE idempotency_key IS NOT NULL`) | `documents_size_positive` (`size_bytes > 0`) |
| `exams` | `id` (`serial`) | `level_id -> education_levels.id (SET NULL)`, `subject_id -> subjects.id (SET NULL)`, `branch_id -> branches.id (SET NULL)`, `university_id -> universities.id (SET NULL)`, `faculty_id -> faculties.id (SET NULL)`, `department_id -> departments.id (SET NULL)`, `original_document_id -> documents.id (SET NULL)` | `slug` (`UNIQUE`), `exams_program_year_idx`, `exams_subject_idx`, `exams_branch_idx`, `exams_university_idx`, `exams_publication_idx` | — |
| `exam_solutions` | `id` (`serial`) | `exam_id -> exams.id (CASCADE)`, `solution_document_id -> documents.id (SET NULL)`, `created_by_uid -> profiles.uid (SET NULL)` | `exam_solutions_exam_idx`, `exam_solutions_exam_official_uidx` (`exam_id, is_official`) | — |
| `favorites` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `favorites_user_item_uidx` (`profile_uid, item_type, item_id`), `favorites_profile_idx` | — |

### 1.4 Courses, Lessons, Practice, Mock Exams & Learning Analytics

| Table | Primary Key | Foreign Keys (`ON DELETE`) | Unique & Lookup Indexes | Check Constraints |
| :--- | :--- | :--- | :--- | :--- |
| `courses` | `id` (`serial`) | `subject_id -> subjects.id (SET NULL)`, `branch_id -> branches.id (SET NULL)`, `level_id -> education_levels.id (SET NULL)` | `slug` (`UNIQUE`), `courses_subject_idx` | — |
| `lessons` | `id` (`serial`) | `course_id -> courses.id (CASCADE)` | `lessons_course_idx` | — |
| `exercises` | `id` (`serial`) | `subject_id -> subjects.id (SET NULL)`, `branch_id -> branches.id (SET NULL)`, `lesson_id -> lessons.id (SET NULL)` | `exercises_subject_idx` | — |
| `quizzes` | `id` (`serial`) | `subject_id -> subjects.id (SET NULL)`, `level_id -> education_levels.id (SET NULL)` | `quizzes_subject_idx` | — |
| `quiz_attempts` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)`, `quiz_id -> quizzes.id (SET NULL)` | `quiz_attempts_profile_idx`, `quiz_attempts_completed_idx`, `quiz_attempts_profile_idempotency_uidx` (`profile_uid, idempotency_key WHERE idempotency_key IS NOT NULL`) | `quiz_attempts_score_bounds` (`score >= 0 AND max_score > 0 AND score <= max_score`), `quiz_attempts_accuracy_bounds` (`0..100`), `quiz_attempts_duration_non_negative` (`duration_seconds >= 0`) |
| `quiz_answers` | `id` (`serial`) | `attempt_id -> quiz_attempts.id (CASCADE)`, `exercise_id -> exercises.id (SET NULL)` | `quiz_answers_attempt_idx` | — |
| `mock_exam_sessions` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)`, `attempt_id -> quiz_attempts.id (SET NULL)` | `attempt_id` (`UNIQUE`), `mock_exam_sessions_profile_idx`, `mock_exam_sessions_status_idx` (`profile_uid, status`) | `mock_exam_sessions_valid_sujet` (`sujet_number IN (1, 2)`), `mock_exam_sessions_valid_status`, `mock_exam_sessions_valid_duration` (`300..18000`), `mock_exam_sessions_valid_max_score` (`(0, 20]`) |
| `mock_exam_grades` | `id` (`serial`) | `session_id -> mock_exam_sessions.id (CASCADE)`, `profile_uid -> profiles.uid (CASCADE)` | `mock_exam_grades_session_idx`, `mock_exam_grades_profile_idx`, `mock_exam_grades_session_exercise_uidx` (`session_id, exercise_id`) | `mock_exam_grades_score_bounds` (`score >= 0 AND max_score > 0 AND score <= max_score AND max_score <= 20`) |
| `student_progress` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)`, `subject_id -> subjects.id (SET NULL)`, `lesson_id -> lessons.id (SET NULL)`, `exam_id -> exams.id (SET NULL)` | `student_progress_profile_idx`, `student_progress_exam_idx`, `student_progress_lesson_idx`, partial unique indexes: `student_progress_subject_uidx`, `student_progress_exam_uidx`, `student_progress_lesson_uidx`, `student_progress_goal_config_uidx`, `student_progress_idempotency_uidx` | `student_progress_mastery_bounds` (`0..100`), `student_progress_study_minutes_non_negative` (`study_minutes >= 0`) |
| `daily_study_tasks` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `daily_study_tasks_user_date_idx` (`profile_uid, task_date`), `daily_study_tasks_starter_uidx` (`profile_uid, task_date, sort_order WHERE sort_order < 10`) | `daily_study_tasks_minutes_positive` (`estimated_minutes > 0`) |
| `daily_goal_milestones` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `daily_goal_milestones_user_date_uidx` (`profile_uid, milestone_date_utc`) | `daily_goal_milestones_positive_vals` (`target_value > 0 AND achieved_value >= 0 AND streak_after >= 1`) |
| `learning_activity_events` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)`, `subject_id -> subjects.id (SET NULL)`, `exam_id -> exams.id (SET NULL)`, `lesson_id -> lessons.id (SET NULL)` | `learning_activity_events_user_idem_uidx` (`profile_uid, idempotency_key`), `learning_activity_events_user_date_idx`, `learning_activity_events_user_occurred_idx`, `learning_activity_events_source_idx` | `learning_activity_events_valid_type`, `learning_activity_events_duration_bounds` (`0..360`), `learning_activity_events_exercise_delta_bounds` (`0..1`) |

### 1.5 AI Tutor, Quota, Rate Limits, Payments & Scheduler

| Table | Primary Key | Foreign Keys (`ON DELETE`) | Unique & Lookup Indexes | Check Constraints |
| :--- | :--- | :--- | :--- | :--- |
| `ai_conversations` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `ai_conversations_profile_idx`, `ai_conversations_updated_idx`, `ai_conversations_profile_updated_id_idx`, `ai_conversations_profile_saved_idx` (partial), `ai_conversations_profile_subject_idx` | `ai_conversations_message_count_non_negative` (`message_count >= 0`) |
| `ai_messages` | `id` (`serial`) | `conversation_id -> ai_conversations.id (CASCADE)` | `ai_messages_conv_idx`, `ai_messages_conv_id_desc_idx`, `ai_messages_conv_role_created_idx`, `ai_messages_conv_role_idempotency_uidx` (partial) | `ai_messages_valid_role` (`role IN ('user', 'assistant')`), `ai_messages_valid_feedback` (`feedback_rating IS NULL OR feedback_rating IN (-1, 1)`) |
| `subscriptions` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `subscriptions_profile_idx`, `subscriptions_profile_status_idx`, `subscriptions_one_active_per_user_uidx` (`profile_uid WHERE status = 'ACTIVE'`) | `subscriptions_price_non_negative` (`price_dzd >= 0`), `subscriptions_valid_status` |
| `payments` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)`, `subscription_id -> subscriptions.id (SET NULL)` | `reference_code` (`UNIQUE`), `payments_profile_idx`, `payments_status_idx`, partial unique indexes: `payments_profile_idempotency_uidx`, `payments_provider_checkout_uidx`, `payments_provider_tx_uidx` | `payments_amount_positive` (`amount_dzd > 0`), `payments_valid_status`, `payments_valid_purpose` |
| `wallet_ledger_entries` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)`, `payment_id -> payments.id (RESTRICT)` | `idempotency_key` (`UNIQUE`), `wallet_ledger_profile_idx`, `wallet_ledger_payment_idx` | `wallet_ledger_balance_after_non_negative`, `wallet_ledger_balance_before_non_negative`, `wallet_ledger_delta_non_zero`, `wallet_ledger_math_consistent` (`balance_before_dzd + delta_dzd = balance_after_dzd`) |
| `payment_webhook_events` | `id` (`serial`) | `payment_id -> payments.id (SET NULL)` | `payment_webhook_provider_event_uidx` (`provider, event_id`), `payment_webhook_payment_idx` | — |
| `ai_daily_quota_buckets` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `ai_daily_quota_user_date_uidx` (`profile_uid, quota_date_utc`) | `ai_daily_quota_consumed_non_negative`, `ai_daily_quota_reserved_non_negative`, `ai_daily_quota_limit_positive` |
| `ai_usage_ledger` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)` | `reservation_token` (`UNIQUE`), `ai_usage_ledger_user_date_idx`, `ai_usage_ledger_status_expires_idx`, `ai_usage_ledger_idempotency_uidx` (`profile_uid, endpoint, idempotency_key WHERE idempotency_key IS NOT NULL`) | `ai_usage_ledger_units_positive`, `ai_usage_ledger_limit_positive`, `ai_usage_ledger_valid_status` |
| `ai_quota_overrides` | `id` (`serial`) | `profile_uid -> profiles.uid (CASCADE)`, `granted_by_uid -> profiles.uid (SET NULL)` | `profile_uid` (`UNIQUE`) | `ai_quota_overrides_limit_positive` |
| `api_rate_limit_buckets` | `id` (`serial`) | — | `api_rate_limit_bucket_window_uidx` (`bucket_key, window_start`), `api_rate_limit_expires_idx` | `api_rate_limit_hit_count_positive` (`hit_count >= 1`) |
| `scheduler_leases` | `job_name` (`text`) | — | `scheduler_leases_expires_idx` (`lease_expires_at`) | — |

---

## 2. SQL Migrations Inventory (`migrations/`)

| File | Purpose & Idempotency |
| :--- | :--- |
| `migrations/0004_atomic_db_invariants.sql` | Normalizes out-of-range values, deduplicates legacy `exam_solutions`, `student_progress`, and `daily_study_tasks` rows, adds `idempotency_key` columns, creates `daily_goal_milestones`, and installs partial unique indexes and domain `CHECK` constraints inside a single `BEGIN ... COMMIT` transaction. |
| `migrations/0005_identity_rbac_hardening.sql` | Normalizes `profiles.email` to lowercase, adds `tokens_revoked_at TIMESTAMPTZ`, and creates `profiles_email_lower_uidx` (`UNIQUE ON lower(email)`). |
| `migrations/0006_practice_exam_grading_security.sql` | Creates `mock_exam_sessions` and `mock_exam_grades` tables with `CHECK` constraints and indexes for server-authoritative mock exam grading. |
| `migrations/0007_tutor_conversation_performance.sql` | Adds composite and partial indexes on `ai_conversations` and `ai_messages` for cursor-paginated thread listings and message retrieval. |
| `migrations/0008_learning_analytics_source_of_truth.sql` | Sets `student_profiles.study_streak_days` default to `0` and creates `learning_activity_events` table with `learning_activity_events_user_idem_uidx` and domain `CHECK` constraints. |
| `migrations/0009_infra_scheduler_leases.sql` | Creates `scheduler_leases` table and `scheduler_leases_expires_idx` for multi-replica background job coordination. |

---

## 3. Schema & Migration Observations (Targeted for Prompt 6)

1. **Bootstrap Schema Baseline vs. Incremental SQL Migrations**:
   - Currently `scripts/qa-db-setup.ts` runs `drizzle-kit push --force` to create base tables from `src/db/schema.ts` and then runs `migrations/0004` through `migrations/0009`. There is no standalone SQL migration runner or `schema_migrations` tracking table for production upgrades without `drizzle-kit push`.
2. **Additional Domain `CHECK` Constraints & Indexes to Audit in Prompt 6**:
   - `documents.visibility` (`CHECK (visibility IN ('PUBLIC', 'AUTHENTICATED', 'PRIVATE'))`).
   - `subscriptions.plan_tier` and `subscriptions.billing_cycle` domain checks.
   - `payments.currency` (`CHECK (currency = 'DZD')`) and `wallet_ledger_entries.entry_type` domain checks.
   - `scheduler_leases.last_status` (`CHECK (last_status IN ('IDLE', 'RUNNING', 'SUCCEEDED', 'FAILED'))`).
