# FAHAMNI — D1 Schema & Migration Integrity Audit (2026-12-24)

Scope: `src/db/schema.d1.ts`, `migrations/d1/0001-0006*.sql`, `functions/api/_shared.ts`, `scripts/**`, `tests/**`.

## Current state
- D1 migrations are 6 plain SQL files (`migrations/d1/0001-0006`). They are NOT registered with Wrangler's tracked-migration flow (no `migrations_dir`, no `_d1_migrations` bookkeeping).
- `npm run verify:migrations` validates the **PostgreSQL** migration set (`migrations/0001-0014*.sql`) on a fresh PostgreSQL database. It does NOT execute or validate `migrations/d1/*.sql`.
- No local SQLite/D1-compatible verifier exists; `sqlite3`/`better-sqlite3` are not installed.

## Findings
1. **F-D1-01 (Medium)**: No automated D1 migration verification in CI. Schema drift between `schema.d1.ts` and `migrations/d1/*.sql` can go undetected.
2. **F-D1-02 (Low)**: Migrations applied manually via `wrangler d1 execute --remote --file=...` in numeric order; partial-failure recovery is manual.
3. **F-D1-03 (Low)**: No schema parity check comparing Drizzle schema to actual D1 schema.

## Recommended remediation
1. Add `migrations_dir` to `wrangler.toml` `[[d1_databases]]` (or move files to `migrations/fahamni-db/`) and use `wrangler d1 migrations apply`.
2. Add a CI step that runs `wrangler d1 execute --local` for each `migrations/d1/*.sql` against a local D1 instance, then introspects schema.
3. Add a parity test comparing `PRAGMA table_info` output to `src/db/schema.d1.ts` columns.
4. Keep PostgreSQL migrations (`migrations/0001-0014`) as legacy/historical; do not treat as active D1.

## Verification status
- PostgreSQL migration verification: PASS (41 tables, 428 columns).
- D1 migration verification: NOT AUTOMATED (manual procedure documented in `docs/DEPLOYMENT.md` §7).
- No production code changes made in this audit.
