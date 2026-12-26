# ADR-0002 — Per-Feature Port/Retire Plan for Express-Only Features

- Status: Proposed
- Date: 2026-12-26
- Supersedes: informal "Express is legacy" assumptions
- Related: ADR-0001

## Context

ADR-0001 keeps Express/PostgreSQL as a separate, explicitly-invoked service for a small set of unported features. Bulk-porting risks regressions and unnecessary duplication; leaving them untracked risks implicit fallbacks. Each feature needs its own decision with acceptance criteria.

## Decision

Port or retire each Express-only feature individually. No bulk port. Each feature keeps its own ADR or a section update to ADR-0001. Until a feature is ported, it must remain explicitly invoked and must not become a hidden fallback for a Cloudflare route.

## Feature plan

| Feature | Current runtime | Decision | Acceptance criteria |
|---|---|---|---|
| AI artifact generation | Express/PostgreSQL | Retire-or-port (evaluate demand) | If ported: D1 schema + CF handler + tests; if retired: remove route and document removal. No dual writes. |
| AI practice hints | Express/PostgreSQL | Retire-or-port | Same as above; hints must not grant entitlements. |
| AI grading | Express/PostgreSQL | Port (high value) | D1 grading tables, handler, regression tests, no Express dependency. |
| Study companion | Express/PostgreSQL | Evaluate | If retained: documented base URL, auth, timeout budget; otherwise retire. |
| Exam/document PDF streaming | Express (+ object store) | Keep Express for now | R2 streaming proxy in CF is the candidate; port only if a real browser test requires it. |
| PDF export | Express | Keep Express for now | Export stays async/background; no user-facing blocking. |
| Refunds | Express/PostgreSQL | Retain Express initiation, CF authority | Express may request provider action; ledger/entitlement changes only via authenticated callback to CF/D1. |

## Consequences

- Pros: incremental, reversible, explicit ownership.
- Cons: Express remains a dependency until features are retired.
- Risks: feature sprawl. Mitigate with the CI guard in `tests/deployment-config-audit.test.ts` and the feature inventory in ADR-0001.
