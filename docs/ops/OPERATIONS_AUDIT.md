# Production Operational & Resilience Audit (Prompt 09)

Read-only assessment. No production data, secrets, or infrastructure were modified.
Legend: App = application code responsibility, Infra = Cloudflare/platform responsibility, Doc = documentation only.

## Control matrix

| # | Control | Current state | Responsibility | Risk if absent | Action |
|---|---|---|---|---|---|
| 1 | Rate limiting / abuse | Rely on Cloudflare edge/WAF + rate-limiting rules; no per-function limiter | Infra (+ optional App) | Abuse/quota exhaustion | Keep edge rules; do not duplicate in-function unless a specific route needs it. Verify rule IDs in dashboard. |
| 2 | Scheduled jobs / Cron | No Cron Trigger or scheduled handler; `SCHEDULER_ENABLED`/advisory-lock is Express-only | App (if needed) | Scheduled notifications may not run on CF | No confirmed product requirement → do not add Cron. Revisit only with a written requirement. |
| 3 | D1 backups / restoration | Platform-managed backups/PITR (verify retention in dashboard); no app role | Infra | Data loss | Document restore procedure; test restore to an isolated DB, never production. |
| 4 | R2 object recovery | Platform versioning/lifecycle; no app role | Infra | Object loss/corruption | Document version/list/restore; verify lifecycle rules. |
| 5 | Admin list pagination | `admin/documents.ts` and `admin/subscriptions.ts` accept `limit`/`offset`, clamp to `MAX_LIMIT`, return `limit`/`offset` | App | Oversized responses | Existing offset pagination is adequate; consider cursor pagination for very large tables (stable ordering). |
| 6 | Query execution limits | Per-endpoint limits/captures exist (e.g., telemetry 50 metrics → 413); no global statement timeout | App (+Infra) | Heavy queries | Keep endpoint caps; add D1 statement-timeout/scan guards at the query layer where justified. |
| 7 | Logging / monitoring | Structured logger (`src/lib/logger.ts`), correlation IDs, error handler; external metrics/traces via platform | App (+Infra) | Blind incidents | Ensure no PII/secrets in logs; wire alerts to error-rate/latency/quota. |
| 8 | Error handling | Central error handler; consistent codes for auth/quota/validation | App | Opaque failures | Keep stable codes; avoid leaking provider/internal details. |
| 9 | Environment consistency | `validateStartupEnvironment` (APP_URL/CORS/secrets presence) | App (+Infra secrets) | Misconfiguration/deploy breakage | Keep strict production validation; secrets via `wrangler secret`, not config. |
| 10 | Deployment / rollback | Build/deploy via CI; `wrangler` rollback/d1 backup documented | Infra (+App) | Bad release | Use preview deploys + staged rollout; rollback via deployment rollback; D1 restore to isolated branch before risky migrations. |

## D1 restore / recovery procedure (documented; not executed)
1. Identify the target restore point (backup/PITR) in the Cloudflare dashboard.
2. Restore to a **new, isolated** D1 database/branch; never overwrite production in place during validation.
3. Run `npm run verify:d1-migrations` against the restored schema to confirm integrity.
4. Run read-only health checks; compare row counts/checksums for key tables.
5. Only after validation, switch the binding if a failover is required; otherwise discard the isolated DB.

## R2 recovery procedure (documented; not executed)
1. Identify the affected objects/time range and enable/use object versioning or the recommended recovery method.
2. Restore copies to an isolated bucket/prefix; validate checksums and content types.
3. Re-point the application binding/prefix only after validation; keep the original for audit.

## Deployment / rollback (documented)
- Deploy to a preview environment first; run `lint`, `build`, `verify:secrets`, `verify:bundle-budget`, `verify:migrations`, `verify:d1-migrations`, and QA.
- Production migration: apply forward-only, backup/branch D1 first, and keep the previous deployment rollbackable.
- Rollback: redeploy the prior deployment; for schema, use a backward-compatible migration or restore to an isolated DB and fail over deliberately.

## Notes
- No Cron Trigger was added because no confirmed product requirement exists (per instructions).
- Offset pagination already present; cursor pagination is optional future work for very large admin tables.
