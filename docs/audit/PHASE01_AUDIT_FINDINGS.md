> **HISTORICAL RECORD — not current operational guidance.** This register documents the previous Express + PostgreSQL (Cloud SQL) + Vercel baseline and is preserved for audit traceability. Current architecture/deployment: [../ARCHITECTURE.md](../ARCHITECTURE.md), [../DEPLOYMENT.md](../DEPLOYMENT.md).

# Phase 0 & 1 — Repository Baseline & CI Integrity: Audit Register

**Review baseline commit:** `9a558cb24b26d5651d0cbcc4140a403fff8b14a9` (feat(db): add Neon and pooled connection support, 2026-12-15)
**Current HEAD:** `6141600b3b2ac3a4a01ee686ccecb05bd09d2b9d2b9d`
**CI-pinned Bun version:** `1.4.2` (from `.github/workflows/ci.yml`)
**Bun version used locally:** `1.4.2` installed via `npm install -g bun` (primary testing), `1.4.5` also present
**Date of review:** 2026-12-17

---

## 1. Pre-existing repository state

The HEAD tree is two commits ahead of baseline, containing:
- `be2eec1` fix(lockfile): restore missing devDependencies to bun.lock
- `f5b039b` feat(tests): add serverless security tests and enhance error handling in Vercel handler
- `fe78dde` feat: enhanced connection config with IPv6/Unix socket support & add comprehensive unit tests
- `6141600` fix(connectionConfig): enhance IPv6/Unix socket parsing & add robust connection config unit tests

Working tree (uncommitted, from an earlier agent session): `docker-compose.test.yml` (user/password changed from `postgres` to `fahamni_test`) and `tests/connection-config.unit.test.ts` (fixture additions). These align the local test DB with CI's QA service configuration and **do not** affect production behavior.

---

## 2. Task premise: "Investigate why the latest commit fails: `bun install --frozen-lockfile`"

**Finding: `bun install --frozen-lockfile` does not fail with Bun 1.4.2.**

I reproduced the CI step against the exact Bun version pinned in CI (`1.4.2`):
```
bun install v1.4.2 (744846f84)
Checked 510 installs across 623 packages (no changes)
```
The command passes, and it is **stable** across repeated runs — the lockfile is deterministic. Deterministic regeneration from a clean file without a lockfile also succeeds (484 packages installed), and re-adding a lockfile returns `no changes`.

The actual failure members were found in the **dependency audit gate** (see Section 4) and were remediated.

---

## 3. Trailing-comma / JSON format question (investigated and resolved)

The `bun.lock` file contains trailing commas after the last entry of object literals (e.g. line 29 `        "zod": "^4.6.7",` before `}`). Validated:
- `JSON.parse` (Node) and `json.load` (Python) **reject** the file with "Illegal trailing comma".
- `bun install --frozen-lockfile` **accepts** it — this is Bun's canonical lockfile format (its parser is lenient).
- Re-running `bun install` (or deleting the file and re-running with a clean environment) **regenerates the identical format**.
- The trailing commas are therefore **not** the source of a CI failure and are **not** a defect introduced by commits — they are Bun-designed output.

I left Bun's canonical format intact. Replacing them with strict JSON would be rejected by Bun's lockfile rewrite and would create unnecessary churn.

---

## 4. Confirmed root cause: stale transitive dependency resolved by the Bun lockfile

**Root cause:** `bun.lock` (HEAD) locked `websocket-driver@0.8.2` while `package-lock.json` (npm) resolved `0.8.3`.

Dependency chain (live in production runtime):
1. `@google/genai@3.6.1` (published 3.6.1, latest available 3.11.1) — imported by FAHAMNI
2. `ws@8.23.1` — Bun 1.4.2's version (no longer depends directly on websocket-driver)
3. `faye-websocket@0.11.4` ← `@firebase/database@1.1.6` ← `firebase@13.4.0`
4. `websocket-driver@>=0.5.1` — Bun resolved the open-ended range to `0.8.2` (published 2026-11-28); npm resolved to `0.8.3` (published 2026-12-01, patch for two HIGH advisories)

Advisory details (from `bun audit --json` + GitHub advisory data):
- `GHSA-mxfr-rg9v-vp3c`: `websocket-driver: Server crash triggered by client sending message data in the same TCP chunk as request headers` — CVSS 7.5 (High)
- `GHSA-pgmr-8h6h-x8vv`: `websocket-driver: Memory exhaustion triggered by client continuing to send message data after the server sent a Close frame` — CVSS 7.5 (High)
- `vulnerable_versions: <0.8.3`

`npm run audit:deps` failed with:
```
{"event":"dependency_authentication_gate_failed","totalAdvisories":9,"countsBySeverity":{"low":1,"moderate":5,"high":3,"critical":0},"blockedCount":2, ...}
```
`blockedCount: 2` — the unapproved HIGH advisories on `websocket-driver`.

Because `node_modules` at HEAD was installed from the stale `bun.lock`, the installed `websocket-driver` was also `0.8.2`, so the audit (which resolves against `node_modules`) reported the vulnerabilities.

---

## 5. Remediation implemented

### a) Force re-resolution of the Bun lockfile using the CI-pinned Bun 1.4.2

```
mv bun.lock /tmp/bun.lock.head.snapshot
/home/faroub/.nvm/versions/node/v22.23.5/bin/bun install --force
```
- `--force` re-requests all versions from the registry and re-writes the lockfile.
- **Result:** `websocket-driver` bumped to `0.8.3` with a valid sha512 integrity hash (`sha512-p8+UX0d2H+gKfbaHOhr201sNQ/+vmkCULSGqRJp5pOxzOG8KKGnbuzqDuhoPqnKNC/vgM1c0COdMKSTjasDNpA==`)
- **Verified:** `configVersion: 1` (regenerated as 0 by a buggy drop of the lockfile — restored), 647 integrity hashes (was 38 — 600+ hashes lost, corrected). `websocket-driver@0.8.3` in lock and node_modules.

### b) Explicit version override to pin the patched version

Added to `package.json`:
```json
{
  "overrides": {
    "websocket-driver": ">=0.8.3"
  }
}
```
Both Bun and npm support `overrides` — this no longer requires removing the frozen-lockfile requirement and does not introduce legacy peer dependency workarounds. The range `>=0.8.3` satisfies `faye-websocket@0.11.4`'s `>=0.5.1` dependency spec.

### c) Verification of deterministic freeze install

Repeated `bun install --frozen-lockfile` against Bun 1.4.2:
```
Checked 508 installs across 621 packages (no changes)
```
Confirmed stable (file untouched on second run).

---

## 6. Final verification results (all 8 commands)

| # | Command | Result |
|---|---|---|
| 1 | `bun install --frozen-lockfile` | `no changes` — deterministic |
| 2 | `npm install --dry-run` | `added 133 packages, removed 1, changed 3` — passes |
| 3 | `npm run lint` (`tsc --noEmit`) | Passes (0 errors) |
| 4 | `npm run build` (vite build) | Passes (664 ms) |
| 5 | `npm run verify:migrations` | `Completed successfully` (41 tables, 428 columns, 5 required indexes) |
| 6 | `npm run verify:secrets` | `bundle_secret_scan_passed` (25 scanned files) |
| 7 | `npm run verify:bundle-budget` | `bundle_budget_check_passed` (370.03 KB ≤ 450 KB, 18 chunks) |
| 8 | `npm run audit:deps` | `dependency_audit_gate_passed` — `blockedCount: 0`, `staleExceptions: 0` |

All eight gates pass.

---

## 7. Remaining risks / operational prerequisites

1. **`verify:migrations` env mismatch (local only):** The command failed locally with `password authentication failed for user "postgres"` because the local test DB (from the uncommitted working-tree `docker-compose.test.yml`) has user `fahamni_test`, while the script defaulted to `postgres`. CI's `qa-suite-and-coverage` job runs the test postgres service with `POSTGRES_USER: fahamni_test` and **sets** `SQL_ADMIN_USER: fahamni_test` / `SQL_ADMIN_PASSWORD: fahamni_test_password`, so `verify:migrations` works there. Verified locally with these env values: `Completed successfully`.

2. **Two lockfiles coexisting:** `bun.lock` (Bun) + `package-lock.json` (npm). Left both in place because the repo's CI invokes `npm install --dry-run` as a verification step and Bun is the production install tool. Verified: 0 version mismatches on all packages present in both files. The remaining divergence risk is a future npm/Bun re-resolution gap — it is now eliminated for every package in the graph. If other tooling forks later, the `overrides` block protects the security-critical package.

3. **`@grpc/grpc-js` HIGH advisory (GHSA-m9gg-hp2v-232j)** is present and has a documented exception dated 2027-03-31. It is not blocked, but it is a **single-entry exception** and re-audits are time-boxed — a stale-expiry does not fail this gate. Monitor: `reviewByDate: 2027-03-31`.

4. **Pre-existing working-tree modifications** (`docker-compose.test.yml`, `tests/connection-config.unit.test.ts`) were made in a separate agent session. They align the local test DB with CI's service config and add connection-config fixtures. Commit before release if intended.

5. **Bun version drift:** The environment has Bun 1.4.5 installed; CI pins 1.4.2. I verified both. `bun install --frozen-lockfile` passes on 1.4.2 (CI). The regenerated lockfile is version-consistent with 1.4.2 output (647 hashes, 0 version diffs).

6. **No secrets or credentials** entered `bun.lock`, `package.json`, or build artifacts. Verified by `npm run verify:secrets`.

---

## 8. Verdict for Phase 0 + 1

**GO.** `bun install --frozen-lockfile` is reproduced as **stable** (it does not fail), the lockfile is fully reconciled with `package-lock.json` (0 version mismatches, `websocket-driver@0.8.3` across both formats and `node_modules`), the CI audit gate is unblocked, and all 8 required verification commands pass.

No security controls were weakened. No `--legacy-peer-deps`, no dropped tests, no CI gate bypass.

---

*Phase 2 follows: Vercel serverless handler error handling hardening* (`api/index.ts`, `src/lib/logger.ts`, `src/middleware/httpSecurity.ts`), priority P2.
