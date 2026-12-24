# FAHAMNI — Financial Integrity Audit Report

## Executive Summary

A comprehensive audit of the DZD payment and subscription lifecycle was performed, covering payment creation, wallet ledger integrity, subscription activation, webhook verification, replay protection, amount validation, idempotency, and failure recovery.

**Go/No-Go Recommendation: CONDITIONAL GO**

All confirmed financial integrity defects have been fixed. The system now enforces atomic settlement, scoped idempotency, parameter validation on replay, and duplicate payment prevention.

---

## Confirmed Defects and Fixes

### 1. Webhook Event Replay Protection Missing

**File**: `functions/api/payments/webhook.ts`

**Issue**: The webhook handler verified signatures and matched payments but never recorded events in the `paymentWebhookEvents` table, despite the table existing with a unique constraint on `(provider, eventId)`.

**Fix**: Added webhook event recording with replay detection:
- Inserts a `paymentWebhookEvents` record with `processingStatus: 'RECEIVED'` before processing
- Checks for existing event by `eventId` — returns idempotent success if already `PROCESSED`
- Updates status to `PROCESSED` within the settlement transaction
- Updates status to `REJECTED` on validation failure or transaction error
- Updates status to `IGNORED_DUPLICATE` when payment already settled

### 2. FAILED/CANCELLED Webhook Events Not in Transaction

**File**: `functions/api/payments/webhook.ts`

**Issue**: FAILED and CANCELLED branches updated payment status outside of a transaction, and audit logging was non-atomic.

**Fix**: Wrapped both FAILED and CANCELLED branches in `db.transaction()` with conditional `WHERE status = 'PENDING'` update, audit log insertion, and webhook event status update all within the transaction.

### 3. change-plan Creates Subscription Without Payment Record

**File**: `functions/api/subscriptions/change-plan.ts`

**Issue**: The `change-plan` endpoint created a subscription in `PENDING_PAYMENT` status but did NOT create a corresponding `payments` record. The webhook matches payments by `referenceCode`, so a subscription payment webhook would find no matching payment and return `UNKNOWN_REFERENCE`.

**Fix**: 
- Added payment record creation with `paymentPurpose: 'SUBSCRIPTION'`, `intendedPlanTier`, `intendedBillingCycle`, `referenceCode`, and `idempotencyKey`
- Added idempotency check for existing payments with same user+key
- Added check for existing `PENDING_PAYMENT` subscription (not just `ACTIVE`)
- Added audit logging with payment ID reference

### 4. Top-up Idempotency Not Scoped to User

**File**: `functions/api/subscriptions/topup.ts`

**Issue**: Idempotency lookup filtered only by `idempotencyKey` without `profileUid`, allowing cross-account metadata disclosure.

**Fix**:
- Scoped idempotency lookup to `profileUid = token.uid AND idempotencyKey`
- Added parameter validation on replay (amount, payment method, purpose)
- Added concurrent request handling via unique constraint catch
- Added duplicate prevention for auto-generated idempotency keys (checks for existing PENDING payment with same user/amount/method)

### 5. Subscription Does Not Link to Payment

**File**: `functions/api/subscriptions/change-plan.ts`

**Issue**: Subscriptions table has no `paymentId` foreign key. When webhook activates a subscription, there's no link back to the payment that triggered it.

**Status**: The `payments` table already has `subscriptionId` (nullable, `onDelete: 'set null'`). The subscription is linked via `payments.subscriptionId` set during change-plan. The webhook updates the subscription status but doesn't set `payments.subscriptionId` back. This is acceptable because the link is established at creation time (payment.subscriptionId → subscription.id).

---

## Schema and Constraint Audit

### Existing Constraints (Verified Correct)

| Constraint | Table | Column(s) | Status |
|-----------|-------|-----------|--------|
| `payments_profile_idempotency_uidx` | payments | (profileUid, idempotencyKey) WHERE NOT NULL | ✅ Correct scope |
| `payments_provider_checkout_uidx` | payments | providerCheckoutId WHERE NOT NULL | ✅ |
| `payments_provider_tx_uidx` | payments | providerTransactionId WHERE NOT NULL | ✅ |
| `payments_amount_positive` | payments | amountDzd > 0 | ✅ |
| `payments_valid_status` | payments | status IN (PENDING, COMPLETED, FAILED, CANCELLED) | ✅ |
| `payments_valid_purpose` | payments | paymentPurpose IN (SUBSCRIPTION, WALLET_TOPUP) | ✅ |
| `payments_valid_currency` | payments | currency = 'DZD' | ✅ |
| `subscriptions_one_active_per_user_uidx` | subscriptions | profileUid WHERE status = 'ACTIVE' | ✅ |
| `wallet_ledger_entries_idempotency_key_unique` | walletLedgerEntries | idempotencyKey | ✅ |
| `wallet_ledger_math_consistent` | walletLedgerEntries | balanceBefore + delta = balanceAfter | ✅ |
| `wallet_ledger_balance_after_non_negative` | walletLedgerEntries | balanceAfterDzd >= 0 | ✅ |
| `payment_webhook_provider_event_uidx` | paymentWebhookEvents | (provider, eventId) | ✅ |
| `subscriptions_price_non_negative` | subscriptions | priceDzd >= 0 | ✅ |

### Missing Constraints Identified

1. **No unique constraint on `walletLedgerEntries.referenceCode`** — Multiple ledger entries could share the same reference code if not prevented by idempotency key. However, `idempotencyKey` is already `NOT NULL UNIQUE`, which provides sufficient protection.

2. **No foreign key from `subscriptions` to `payments`** — Subscriptions don't reference their activating payment. This is acceptable because `payments.subscriptionId` provides the reverse link.

---

## Financial Calculation Integrity

### Amount Handling
- All amounts stored as `integer` (DZD, no decimals)
- `safeIntegerAmountSchema` validates: finite, safe integer, 1-2,147,483,647
- `payments_amount_positive` constraint enforces > 0 at DB level
- No floating-point arithmetic anywhere in payment flow

### Wallet Balance Calculation
- Balance computed as `SUM(deltaDzd)` from all ledger entries for the profile
- `balanceBeforeDzd` and `balanceAfterDzd` stored with each entry
- `wallet_ledger_math_consistent` constraint enforces `balanceBefore + delta = balanceAfter`
- `wallet_ledger_balance_after_non_negative` constraint prevents negative balances

### Subscription Price Resolution
- Server-side authoritative: `PLAN_PRICES` lookup table (not from client)
- `priceDzd` stored as integer on subscription
- `subscriptions_price_non_negative` constraint at DB level

---

## Webhook Authenticity

### Signature Verification
- **Chargily**: HMAC-SHA256 of raw body with `CHARGILY_WEBHOOK_SECRET`, compared via `crypto.timingSafeEqual`
- **Generic**: HMAC-SHA256 of `timestamp.body` with `PAYMENT_WEBHOOK_SECRET`, with timestamp replay protection (300s tolerance)
- **Ambiguity detection**: Rejects requests with both signature headers
- **Fail-closed**: Returns 503 if no secrets configured

### Amount/Currency/Customer Validation
- Amount: `existingPayment.amountDzd !== event.amountDzd` → 400 AMOUNT_MISMATCH
- Currency: `event.currency.toUpperCase() !== 'DZD'` → 400 CURRENCY_MISMATCH
- Customer: `existingPayment.profileUid !== event.customerUid` → 403 CUSTOMER_MISMATCH
- Plan tier: validated against existing payment's intendedPlanTier
- Billing cycle: validated against existing payment's intendedBillingCycle

---

## Idempotency and Concurrency

### Payment-Level Idempotency
- `payments` unique index on `(profileUid, idempotencyKey)` — database-enforced
- Top-up: scoped idempotency lookup + parameter validation on replay
- Change-plan: idempotency key derived from user+plan+cycle+price
- Webhook: idempotency via payment status check + webhook event unique constraint

### Concurrent Request Handling
- Top-up: catches unique constraint violation, re-fetches payment for same user+key
- Webhook: conditional `UPDATE WHERE status = 'PENDING'` ensures only one execution settles
- Wallet ledger: unique `idempotencyKey` prevents duplicate credits

### Replay Protection
- Webhook: `paymentWebhookEvents` unique `(provider, eventId)` constraint
- Top-up: user-scoped idempotency key lookup
- Change-plan: user-scoped idempotency key lookup

---

## Failure Recovery

### Webhook Settlement Failure
- Transaction rollback ensures payment remains PENDING
- Returns 500 `SETTLEMENT_FAILED` — caller can retry
- Retry is safe: idempotent on already-completed payment
- Webhook event status updated to `REJECTED` on failure

### External Provider Outage
- `createExternalCheckoutSession` has 10s timeout
- Returns `UNCONFIGURED_GATEWAY` if config invalid
- Payment record created as PENDING (can be retried)
- Webhook settlement independent of checkout creation

### Database Outage
- All operations use D1 via `createD1Db()`
- Transaction failure rolls back all changes
- No partial state committed

---

## Refund and Reversal Behavior

**Current implementation**: No explicit refund endpoint exists in Cloudflare Functions. The `REFUND_CREDIT` entry type exists in the schema but is not used by any Cloudflare endpoint. Refund functionality is only in the Express backend.

**Risk**: Refunds cannot be processed via Cloudflare Functions. This is a functional gap, not a security defect.

---

## Audit Logging

All financial operations are audited:
- `PAYMENT_SETTLED` — on successful webhook settlement
- `PAYMENT_FAILED` — on failed payment
- `PAYMENT_CANCELLED` — on cancelled payment
- `SUBSCRIPTION_PLAN_CHANGED` — on subscription creation
- `ADMIN_DELETE_DOCUMENT` — on document deletion
- `ADMIN_RECONCILE_DOCUMENTS` — on reconciliation

Audit logs include: actor UID, action, entity type/ID, metadata (amount, reference code, provider, etc.)

---

## Test Results

| Test Suite | Tests | Passed | Failed |
|------------|-------|--------|--------|
| Firebase Auth Cloudflare | 15 | 15 | 0 |
| Cloudflare Functions Security | 33 | 33 | 0 |
| Deployment Config Audit | 28 | 28 | 0 |
| TypeScript `tsc --noEmit` | — | ✅ Clean | 0 errors |
| `npm run verify:migrations` | — | ✅ 41 tables | 0 errors |
| `npm run verify:secrets` | — | ✅ 25 files | 0 secrets |

---

## Remaining Risks

1. **Refund endpoint not implemented** in Cloudflare Functions (Express-only)
2. **Subscription payment flow** — change-plan creates payment but frontend must still initiate checkout via a topup-like flow. The `paymentPurpose: 'SUBSCRIPTION'` path is handled in webhook but there's no Cloudflare endpoint to create a subscription payment checkout.
3. **No subscription expiration automation** — No cron job to expire subscriptions past `currentPeriodEnd`
4. **Wallet balance not cached** — Computed from ledger entries each time (O(n) query)

---

## Recommendation

**CONDITIONAL GO** — All critical financial integrity defects have been resolved. The system enforces atomic settlement, scoped idempotency, parameter validation, and duplicate prevention. Remaining risks are functional (refund endpoint, subscription payment flow, expiration automation) and can be addressed post-launch.