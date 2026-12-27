# Baseline Verification

Date: 2026-12-27

| Command | Result | Details |
|---|---|---|
| npm run lint | PASS | tsc --noEmit clean |
| npm run build | PASS | built in 3.68s; entry index 466.23 kB |
| npm run verify:secrets | PASS | 25 files scanned |
| npm run verify:bundle-budget | PASS | entry 455.3 kB / 475; no errors |
| npm run verify:d1-migrations | PASS | 7 migrations, 41 tables |
| npm run test:frontend | PASS | 4 files, 33 checks |
| npm run test:unit | PASS | 24/24 files, 262 checks |
| npm run test:api | PASS | 1/1 files, 11 checks |

Dependencies installed via `bun install --frozen-lockfile` (559 installs, no changes).

Pre-existing failures: none.
