# FAHAMNI — Algerian Educational Platform

Bilingual/trilingual AI-powered learning and exam preparation platform for Algerian BEM, BAC, and University (LMD) students.

---

## Supported Package Managers & Installation

FAHAMNI supports deterministic, clean installations using both **Bun** (primary) and **npm** (secondary). The primary lockfile is pinned in `bun.lock`.

### Installation

```bash
# Recommended (Bun):
bun install --frozen-lockfile

# Alternative (npm):
npm install
```

> [!IMPORTANT]
> **Strict Peer Dependency Resolution Policy**  
> Using `--legacy-peer-deps` as a workaround is strictly prohibited. CI enforces clean peer dependency resolution via `bun install --frozen-lockfile` and dry-run `npm install` checks.

---

## Core Scripts & Commands

```bash
# Typecheck TypeScript source
npm run lint

# Build production bundle (Vite)
npm run build

# Verify no server secrets exposed in dist bundle
npm run verify:secrets

# Run dependency audit gate
npm run audit:deps

# Run full automated QA suite
npm run test
```

### QA Test Suite & Database Setup

The QA test suite runs against an isolated PostgreSQL database (`SQL_DB_NAME` ending in `_test`, e.g. `fahamni_test`). It **refuses** to execute against non-`_test` database names to prevent accidental mutation of development or production data.

#### 1. Start PostgreSQL Test Container (Quickest)

```bash
# Starts local PostgreSQL test container on port 5432
npm run test:db:start
```

#### 2. Run Test Suites

```bash
# Run complete 15-file QA suite (145 live measured checks)
npm test

# Run individual test tiers
npm run test:frontend   # In-memory React & JSDOM tests (3 files / 28 checks, no PostgreSQL required)
npm run test:unit       # Domain security & repository unit tests (10 files / 95 checks)
npm run test:api        # Express API integration tests (1 file / 10 checks)
npm run test:e2e        # End-to-end critical workflow tests (1 file / 12 checks)
npm run test:browser    # Playwright Chromium browser E2E workflows (real Chromium instance)
npm run test:coverage   # Full QA suite with c8 V8 coverage reports (84.47% statements)
```

#### 3. Stop PostgreSQL Test Container

```bash
npm run test:db:stop
```

> [!NOTE]
> **PostgreSQL Preflight & Safety Guards**  
> If PostgreSQL is stopped when running database tests, `npm test` prints clear, copy-ready start commands instead of emitting raw connection stack traces.

### Dependency Audit & Vulnerability Gate

```bash
npm run audit:deps
```

- **Primary Audit Runner**: Runs `bun audit --json` when `bun` is available on `PATH`.
- **Fallback Audit Runner**: Automatically falls back to `npm audit --json` when `bun` is unavailable.
- **Policy Normalization**: Outputs from both audit runners are normalized into a single advisory model and evaluated against identical severity gates, unapproved vulnerability blocks, and documented exception policies (`DOCUMENTED_AUDIT_EXCEPTIONS`).
- **Structured Error Handling**: If neither `bun` nor `npm` is available on `PATH`, a clean, structured JSON error is emitted without raw `ENOENT` process spawn stack traces.

---

## Dependency Graph & Peer Resolution Architecture

- **Vite 8 & `@tailwindcss/vite`**: Expect `esbuild@^0.27.0 || ^0.28.0` (provided transitively by `tsx` / `esbuild@0.28.x`).
- **Drizzle Kit (`drizzle-kit@0.31.11`)**: Uses nested `esbuild@^0.25.4` (or `0.18.20` CLI utilities).
- **Direct `esbuild` Dev Dependency**: Removed from root `package.json` because `esbuild` is not directly imported in application code. Removing the top-level constraint allows both `bun` and `npm` to construct a valid, unconflicted dependency tree.
