# FAHAMNI — Financial Integrity: Payment, Wallet & Subscription Invariants

**Date:** 2026-12-23  
**Repository:** `faroub/Fahamni-`  
**Currency:** DZD (Algerian Dinar)  
**Payment provider:** Chargily Pay V2  

---

## 1. Payment Lifecycle State Transitions

```
PENDING ──webhook paid──► COMPLETED ──► ACTIVE (subscription)
   │                          │
   │                          └─► wallet credited (credits_dzd += amountDzd)
   │
   └─webhook failed/canceled──► FAILED (terminal, no wallet credit)
   │
   └─stale (past cutoff)───────► EXPIRED (by expireStalePendingPayments)
```

**Invariant:** A payment can never transition from COMPLETED back to PENDING or FAILED. Completed payments are terminal.

---

## 2. Webhook Security Invariants

| Invariant | Enforcement | Location |
|-----------|-------------|----------|
| HMAC-SHA256 signature verified over raw body | `crypto.timingSafeEqual` | `src/services/paymentGateway.ts` |
| Replay window enforced (300 seconds) | Timestamp check | `src/services/paymentGateway.ts` |
| Ambiguous/missing signatures rejected | Reject before parsing | `src/services/paymentGateway.ts` |
| Duplicate event IDs deduped | `(provider, event_id)` unique index | `src/db/subscriptions.ts` |
| Conflicting payload replay detected | `CONFLICTING_EVENT_PAYLOAD` → 409 | `src/services/paymentGateway.ts` |
| Currency verified as DZD | `amountDzd === payment.amountDzd` | `src/db/subscriptions.ts` |
| Amount matches authoritative DB record | Exact match required | `src/db/subscriptions.ts` |
| Customer identity matches original payment | Checkout session binding verified | `src/db/subscriptions.ts` |
| Payment reference not reusable across accounts | UID + payment reference binding | `src/db/subscriptions.ts` |

---

## 3. Wallet Ledger Invariants

| Invariant | Enforcement | Location |
|-----------|-------------|----------|
| Every wallet movement has immutable ledger record | `wallet_ledger_entries` insert per movement | `src/db/subscriptions.ts` |
| Ledger reconciles with wallet balance | CHECK constraint: `credits_dzd = SUM(delta)` | `src/db/schema.ts` |
| No direct balance manipulation without transaction | All movements go through `purchaseSubscriptionWithWallet` | `src/db/subscriptions.ts` |
| Concurrent debits cannot overspend | `student_profiles FOR UPDATE` + `credits_dzd >= 0` CHECK | `src/db/schema.ts`, `src/db/subscriptions.ts` |
| Negative balances impossible | PostgreSQL CHECK constraint | `src/db/schema.ts` |
| Wallet debits are attributable | Ledger entries reference payment/subscription ID | `src/db/schema.ts` |
| Admin wallet modifications auditable | `admin_audit_logs` immutable append-only | `src/db/users.ts` |

---

## 4. Subscription Entitlement Invariants

| Invariant | Enforcement | Location |
|-----------|-------------|----------|
| Subscription activation atomic with payment settlement | Single transaction | `src/db/subscriptions.ts` |
| No overlapping entitlements | Unique constraint on active subscription per student | `src/db/schema.ts` |
| Expired subscriptions lose paid privileges | `expireStalePendingPayments` + status check | `src/db/subscriptions.ts` |
| Failed/cancelled payments cannot activate subscriptions | Status gate: only COMPLETED → ACTIVE | `src/db/subscriptions.ts` |
| Concurrent payment requests cannot create duplicate subscriptions | `FOR UPDATE` locking + idempotency keys | `src/db/subscriptions.ts` |
| Refund/reversal preserves financial history | Ledger entries are append-only; reversals add new entries | `src/db/schema.ts` |

---

## 5. Concurrency & Failure Guarantees

| Scenario | Guarantee | Mechanism |
|----------|-----------|-----------|
| Duplicate webhook delivery | Idempotent — second delivery is a no-op | `(provider, event_id)` unique index |
| Concurrent payments for same student | No double-spend; one succeeds, other waits or fails | `FOR UPDATE` row lock |
| Failed transaction leaves partial state | No partial state — full rollback | Single database transaction |
| Provider timeout during checkout | 10s `AbortController` timeout; no entitlement granted | `EXTERNAL_CHECKOUT_TIMEOUT_MS` |
| Payment settlement succeeds but wallet credit fails | Atomic rollback — neither commits | Transaction boundary |
| Stale pending payments | Auto-expired by scheduled job | `expireStalePendingPayments()` |

---

## 6. Tests Covering Financial Invariants

- `tests/financial-security.test.ts` — 15 checks (wallet, subscription, payment integrity)
- `tests/payment-security.test.ts` — 9 checks (webhook verification, replay, dedup)
- `tests/chargily-provider-contract.test.ts` — 4 checks (provider webhook parsing)
- `tests/db-atomicity.test.ts` — 8 checks (transaction isolation, orphan reconciliation)

**Note:** No real payment credentials or transactions are used in testing. All provider interactions use test fixtures and mock responses.
