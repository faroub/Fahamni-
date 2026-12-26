# ADR-0001 — Cloudflare Pages vs Express/PostgreSQL Service Boundaries

- Status: Accepted (decision record; no large-scale port performed)
- Date: 2026-12-26
- Supersedes: informal dual-backend assumptions in pre-2026-12-24 audit docs

## Context

FAHAMNI runs on Cloudflare Pages Functions + D1 + R2 + Firebase (RS256) in production, with a legacy Express 5 + PostgreSQL service retained for local development and a set of unported features. Both runtimes authenticate Firebase ID tokens (RS256) but maintain separate persistence. There is no documented boundary for which features live where, how they authenticate across the boundary, or how routing is resolved.

## Decision

1. **Cloudflare Pages Functions are the production default** for all stateless HTTP API surface that fits D1/R2 and the existing handlers.
2. **Express/PostgreSQL remains a separate, explicitly-invoked service** only for features that are not ported: AI artifact generation, AI practice hints, AI grading, study companion, PDF streaming/export, and refunds. It is not a hidden fallback and must not receive payment authority.
3. **No dual authority**: payments/subscriptions are owned by Cloudflare + D1 (webhook is the only settlement path). Express must not grant entitlements or mutate payment state.
4. **Frontend routing is explicit**: same-origin `/api/*` resolves to Cloudflare Functions in production. Express-only routes are called only through a configured, documented base URL (development) or an explicit, authorized proxy (production), never implicitly.
5. **Authentication**: each runtime verifies the Firebase ID token (RS256, issuer/audience/exp/iat/auth_time, revocation via D1 where DB-backed). There is no shared session cookie across runtimes. If service-to-service calls are introduced, use OIDC/mTLS with short-lived credentials; never trust a forwarded user role.
6. **Data**: Cloudflare features use D1 (`src/db/schema.d1.ts`); Express features use PostgreSQL (`src/db/schema.ts`). A feature must not write to both for the same entity.

## Feature inventory (verified)

| Feature | Runtime | DB | Notes |
|---|---|---|---|
| Auth/account state, profile, notifications, achievements | Cloudflare | D1 | `authenticateRequestWithDb` on user routes |
| Exams (list/detail/publish gate), bookmarks/favorites, practice exercises/submit | Cloudflare | D1 | publication filters enforced |
| Daily goal snapshot/trends/config/SSE, tasks CRUD, streaks/leaderboards | Cloudflare | D1 | D1 snapshot/leaderboard/trends logic |
| Subscriptions, payments, webhook (idempotent), plan change, top-up | Cloudflare | D1 | webhook is sole settlement path |
| AI tutor solve (quota/reservation) | Cloudflare | D1 | Gemini via bounded timeout/validation |
| AI artifact generation | Express | PostgreSQL | not ported |
| AI practice hints | Express | PostgreSQL | not ported |
| AI grading | Express | PostgreSQL | not ported |
| Study companion | Express | PostgreSQL | not ported |
| Exam/document PDF streaming, PDF export | Express | PostgreSQL (+ object store) | not ported |
| Refunds | Express | PostgreSQL | not ported; must not bypass CF payment authority |

## Service boundary contract (for any Express feature)

- **Explicit route**: Express-only endpoints are namespaced and documented; the frontend sets a base URL only via configuration.
- **Auth**: verify the Firebase ID token in Express; for cross-service calls use a service identity (OIDC/mTLS), not a user-supplied role.
- **DB dependency**: document the PostgreSQL tables/transactions used; no shared D1/Postgres dual writes.
- **Timeouts/errors**: bounded upstream timeouts; structured error codes; no secrets in responses.
- **Payments/refunds**: Express refund initiation may request a provider action, but entitlement changes and ledger authority remain in Cloudflare/D1 via a verified, authenticated callback. If that cannot be guaranteed, the feature must be ported to Cloudflare or retired.

## Consequences

- Pros: clear ownership, no duplicated financial/auth authority, incremental porting, safe local Express dev.
- Cons: two persistence models and two auth paths to maintain; Express remains a deployment/dependency.
- Risks: undocumented Express calls from the frontend; divergence in shared domain logic (goal/leaderboard). Mitigate with the contract tests and the D1/PG migration verifiers.

## Follow-ups

1. Add a CI check that fails if the frontend references an unnamespaced/implicit Express base in production.
2. Port or retire each Express-only feature per its own ADR; do not bulk-port.
3. If cross-service calls are added, define OIDC/mTLS and a timeout budget before implementation.
