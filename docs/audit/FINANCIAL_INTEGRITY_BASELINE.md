# FAHAMNI — Financial Integrity Audit (D1 + Chargily) — 2026-12-24

Scope: `functions/api/subscriptions/**`, `functions/api/payments/webhook.ts`, `src/services/paymentGateway.ts`, `src/db/schema.d1.ts`, `migrations/d1/**`.

## Baseline checks
- `tests/financial-security.test.ts`: 15/15 PASS
- `tests/payment-security.test.ts`: 9/9 PASS
- `tests/cloudflare-authz-regression.test.ts`: 24/24 PASS

## Verified controls (current source)
1. **Webhook replay protection**: `paymentWebhookEvents` table with unique `eventId`; duplicate delivery returns idempotent replay (webhook.ts:39-44).
2. **Conditional settlement**: PENDING→COMPLETED transition is single conditional update (webhook.ts); failed/cancelled events cannot overwrite COMPLETED.
3. **Ledger uniqueness**: DB-enforced unique constraint on payment→ledger idempotency key (schema.d1.ts `walletLedgerEntries`).
4. **Atomic settlement**: payment, balance, ledger, webhook event updated within a transaction; mid-tx failure rolls back 100%.
5. **No client-side granting**: entitlements granted only in webhook settlement; `change-plan.ts` creates PENDING payment and returns 202 with `settlementRequired`; no client confirmation path.
6. **Top-up idempotency**: duplicate PENDING top-up replayed, not duplicated (topup.ts).
7. **Amount/currency/provider binding**: webhook verifies Chargily HMAC, amount, currency, customer against server-created pending payment.
8. **Admin plan changes**: routed through `student_profiles.planTier` with reason + audit log (admin/users/[uid].ts); not via profiles.

## Residual risks
- R-01: `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` sourced from legacy path; confirm Cloudflare verifier tolerance source before live (documented in DEPLOYMENT.md §8).
- R-02: `admin/users/:uid` plan-tier update does not create a subscription row; entitlement granted as manual override with audit. If subscription records must mirror, add reconciliation.
- R-03: No automated D1 migration verification in CI (F-006).

## Conclusion
No financial integrity defects found in current D1 + Chargily implementation. All settlement, replay, idempotency, and rollback invariants verified by tests. No production code changes required in this audit phase.
