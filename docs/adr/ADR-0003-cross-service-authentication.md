# ADR-0003 — Cross-Service Authentication and Authorization

- Status: Proposed
- Date: 2026-12-26
- Related: ADR-0001, ADR-0002

## Context

Cloudflare and Express runtimes both verify Firebase ID tokens (RS256) but maintain separate persistence. If service-to-service calls are introduced (e.g., Express invoking a Cloudflare endpoint, or a proxy), there must be no implicit trust of a forwarded user role or a shared session cookie.

## Decision

1. **No shared session cookie** across runtimes. Each runtime verifies the Firebase ID token independently (issuer, audience, exp, iat, auth_time, revocation via D1 where DB-backed).
2. **Cross-service calls use a service identity**, not a user identity: OIDC (short-lived ID token) or mTLS with a service certificate. Never forward a user-supplied role or token as proof of authorization.
3. **Authorization is re-derived** in the receiving service from its own data store; a caller's claim about a user's role is not trusted.
4. **Timeout and error budget**: every cross-service call has a bounded upstream timeout, a retry policy with backoff, and structured error codes. No secrets in responses or logs.
5. **Audit**: cross-service calls are logged with correlation IDs; permission denials are recorded.
6. **No cross-service calls are introduced** until OIDC/mTLS credentials and the timeout budget are defined and provisioned.

## Consequences

- Pros: prevents privilege escalation and confused-deputy issues; clear audit trail.
- Cons: additional credential lifecycle and infra work before any cross-service feature ships.
- Risks: premature integration. Mitigate by keeping features single-runtime until a concrete need is approved.
