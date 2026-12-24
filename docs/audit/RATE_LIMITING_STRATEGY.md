# FAHAMNI — Rate Limiting & Abuse Protection Strategy (Cloudflare)

## Mechanism
- Primary: Cloudflare Rate Limiting Rules / WAF at the edge (configured in dashboard), keyed by IP (`CF-Connecting-IP`, trusted) and by user UID for authenticated routes.
- Secondary: in-Function D1-backed sliding-window counters for expensive operations where edge rules are insufficient. In-memory Maps are NOT used (not distributed).

## Trusted IP source
- Use `request.headers.get('cf-connecting-ip')` only. Never trust `x-forwarded-for` or client-supplied headers. If absent, fall back to a coarse bucket (e.g., `unknown`) and apply stricter limits.

## Proposed thresholds (per minute unless noted)
| Route group | Per-IP | Per-user | Notes |
|---|---|---|---|
| `/api/auth/*` (bootstrap) | 10 | — | protect bootstrap token |
| Gemini endpoints (solve/artifact/hint/grade/study-companion) | 30 | 20 | expensive AI |
| `/api/subscriptions/topup`, `change-plan` | 10 | 5 | payment creation |
| `/api/payments/webhook` | — | — | exempt (provider retries); signature-verified |
| `/api/admin/exams/*/upload-pdf` | 20 | 10 (admin) | large uploads |
| `/api/progress/analytics`, learning goals | 60 | 30 | analytics |
| `/api/telemetry/performance` | 30 | — | already capped 50 metrics/batch |
| Default authenticated | 120 | 60 | baseline |

## 429 behavior
- Return HTTP 429 with `Retry-After` (seconds) and JSON `{ error, code: 'RATE_LIMITED', retryAfter }`.
- Webhook endpoints must NOT be rate-limited (provider retries with backoff).

## Distributed limiter (D1-backed, sketch)
Table `rate_limit_buckets (key TEXT, window_start INTEGER, count INTEGER, PRIMARY KEY(key, window_start))`.
Atomic: `INSERT ... ON CONFLICT(key,window_start) DO UPDATE SET count=count+1` then read; if count > limit, reject with 429. Cleanup via cron.

## Anti-bypass
- Key by authenticated UID when available; fall back to IP only for unauthenticated.
- Do not trust client-provided identifiers; derive user from verified Firebase token.
- Multiple accounts from same IP share IP bucket (coarse) but per-user limits still apply.

## Operational config
- Thresholds configurable via `[vars]` (e.g., `RATE_LIMIT_DEFAULT_PER_MIN`) and secrets if needed.
- Monitor 429 rates via Cloudflare analytics; tune thresholds.

## Status
Strategy documented. Implementation requires: (a) D1 table migration for buckets, (b) helper in `functions/api/_shared.ts`, (c) per-route wiring, (d) tests. In-memory limiter in `src/services/aiRateLimiter.ts` is legacy/unused (dead module, already identified for removal). Production distributed enforcement should prefer Cloudflare Rate Limiting Rules at the edge.
