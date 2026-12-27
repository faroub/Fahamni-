# Legacy Express/PostgreSQL Decision

## Inventory (Express/PostgreSQL-only files)
- server.ts
- src/db/schema.ts
- src/db/connectionConfig.ts
- scripts/migrate.ts
- scripts/qa-db-setup.ts
- vercel.json
- migrations/0001-0014*.sql
- docker-compose.test.yml
- tests importing the above (serverless-security, connection-config, etc.)

## Feature parity
| Feature | Status |
|---|---|
| AI generation (Gemini) | ported (functions/api/tutor/solve.ts) |
| PDF streaming/export | Express-only |
| Refunds / payments | ported (functions/api/payments/*) |
| Auth | ported (Firebase + D1) |
| Exams / documents | ported (functions/api/exams/*) |

## Tests depending on Postgres
- tests/connection-config.unit.test.ts
- tests/storage-failure-matrix.test.ts (partial)
- tests/serverless-security.test.ts

## Risks of keeping both
- Drift between schemas; confusion in CI; double maintenance.

## Options
- A: Retire Express now (remove server, pg, vercel config; archive migrations).
- B: Fence Express for local dev only (dev:legacy; deprecation banner).

## Recommendation
Option A, after confirming PDF streaming/export is either ported or dropped.
