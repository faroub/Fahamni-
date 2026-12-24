# FAHAMNI — Algerian Educational Platform

Bilingual/trilingual AI-powered learning and exam preparation platform for Algerian BEM, BAC, and University (LMD) students.

---

## Architecture

FAHAMNI runs on **Cloudflare Pages Functions** with **D1** (SQLite) database and **R2** object storage for documents.

| Layer | Technology |
|-------|-----------|
| Edge Runtime | Cloudflare Pages Functions |
| Database | Cloudflare D1 (SQLite via Drizzle ORM) |
| Object Storage | Cloudflare R2 (PDFs, documents) |
| Auth | Firebase Authentication (RS256 JWT verification) |
| Frontend | React 19 + Vite 6 |
| Schema | `src/db/schema.d1.ts` (Drizzle SQLite schema) |
| Migrations | `migrations/d1/0001-0006.sql` (D1) · `migrations/0001-0014*.sql` (previous PostgreSQL) |

> **Active vs legacy/alternate:** The active runtime is Cloudflare Pages Functions + D1 + R2 + Firebase (above). The repository also retains a previous Express 5 + PostgreSQL 16 + Vercel implementation (`server.ts`, `src/db/schema.ts`, `migrations/0001-0014*.sql`, `vercel.json`) used by local development and by routes not yet ported to Cloudflare (notably AI generation and PDF streaming/export). The QA suite provisions a PostgreSQL test database; Cloudflare-specific unit tests use mocked D1/R2. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the authoritative architecture and [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for deployment. Note: `npm run verify:migrations` validates the PostgreSQL migrations, not the D1 SQL files.

---

## Documentation and commands

- Authoritative architecture: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Production deployment: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)
- Testing: [`docs/TESTING.md`](docs/TESTING.md) · Local development: [`docs/LOCAL_TESTING.md`](docs/LOCAL_TESTING.md)

Every command in this README is a `package.json` script. External platform commands (Wrangler, Docker, PostgreSQL tools, Playwright browsers) are documented with their purpose in [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md#10-command-reference-packagejson-vs-external-platform-commands) and are not `npm` scripts.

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

> [!TIP]
> **Local Developer Guide**: For a dedicated step-by-step guide on building, running, and testing locally, see [`docs/LOCAL_TESTING.md`](docs/LOCAL_TESTING.md).

```bash
# Typecheck TypeScript source
npm run lint

# Build production frontend bundle (Vite)
npm run build

# Verify D1 schema migrations
npm run verify:migrations

# Verify no server secrets exposed in dist bundle
npm run verify:secrets

# Verify bundle size budgets
npm run verify:bundle-budget

# Run dependency audit gate
npm run audit:deps

# Run full automated QA suite
npm run test

# Run complete CI pipeline (all stages)
npm run ci
```

### QA Test Suite & Database Setup

The QA test suite provisions an isolated **PostgreSQL** test database (`SQL_DB_NAME` ending in `_test`, e.g. `fahamni_test`) via Docker Compose. It **refuses** to execute against non-`_test` database names to prevent accidental mutation of development or production data. Cloudflare-specific tests use mocked D1/R2 fixtures and do not require a real D1.

#### 2. Run Test Suites

```bash
# Run full automated QA suite across all configured test tiers
npm test

# Run individual test tiers
npm run test:frontend   # In-memory React & JSDOM component, routing & storage tests (no D1 required)
npm run test:unit       # Domain security, repository, analytics, database & documentation consistency tests
npm run test:api        # Pages Functions route integration & route security tests
npm run test:e2e        # End-to-end critical user workflow & state transition tests
npm run test:browser    # Playwright Chromium browser E2E workflows (real Chromium instance)
npm run test:coverage   # Full QA suite with c8 V8 coverage reports
```

#### 3. QA Suite Architecture & Tier Descriptions

The QA test suite entries are configured in [`scripts/run-qa-suite.ts`](scripts/run-qa-suite.ts). Test execution progress and check counts are dynamically printed by the QA runner upon execution:

* **Unit Suite (`npm run test:unit`)**: The unit suite contains all entries classified as unit tests in `ALL_SUITES`, covering identity, auth/RBAC, financial security, payment verification, AI endpoint/quota controls, database atomicity, practice/exam security, tutor persistence, learning analytics, document storage, infrastructure production security, and documentation consistency.
* **Frontend Suite (`npm run test:frontend`)**: The frontend suite contains all entries classified as frontend tests in `ALL_SUITES`, covering React component rendering, client-side routing, browser storage utilities, and MathText KaTeX parsing in an in-memory JSDOM environment without requiring D1.
* **API Suite (`npm run test:api`)**: The API suite contains all entries classified as API integration tests in `ALL_SUITES`, covering real Pages Functions route handlers, middleware pipelines, and HTTP request/response contracts.
* **E2E Suite (`npm run test:e2e`)**: The E2E suite contains all entries classified as E2E workflow tests in `ALL_SUITES`, covering multi-step student and administrator workflows.
* **Browser Suite (`npm run test:browser`)**: The browser suite executes Playwright Chromium E2E workflows across desktop (`desktop-chromium`) and mobile (`mobile-chromium` / Pixel 5) viewports against a live Pages Functions test server instance. It validates Google sign-in auth, 3-step onboarding, paid-plan & wallet UI states, mobile drawer navigation, side-by-side canvas PDF rendering and downloads, multi-turn AI tutor conversations, active exam session persistence across reloads, 403 admin route restrictions, durable logout, skip links, and 401/403/404/500 UI error recovery.

The actual check count for each file and suite is printed by the QA runner during execution.

#### 4. Stop D1 Test Database

```bash
npm run test:db:stop
```

> [!NOTE]
> **PostgreSQL test-database preflight & safety guards**  
> If the PostgreSQL test database is stopped when running database tests, `npm test` prints clear, copy-ready start commands instead of emitting raw connection stack traces.

### Continuous Integration (CI) Pipeline

The full local and remote CI pipeline is executed via:

```bash
npm run ci
```

This command executes all CI validation stages sequentially:
1. `npm run lint` — TypeScript static type-checking (`tsc --noEmit`).
2. `npm run build` — Production Vite frontend build (`dist`).
3. `npm run verify:migrations` — PostgreSQL migration verification on a fresh database (not D1 SQL).
4. `npm run verify:secrets` — Secret scanner ensuring zero credentials or keys bleed into `dist/`.
5. `npm run verify:bundle-budget` — Bundle size budget enforcement for entry, vendor, and route chunks.
6. `npm run audit:deps` — Dependency vulnerability and advisory policy evaluation gate.
7. `npm run test:coverage` — Full QA suite execution with c8 V8 coverage reporting.
8. `npm run test:browser` — Playwright Chromium browser E2E workflow suite.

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

- **Vite 6 & `@tailwindcss/vite`**: Expect a compatible transitive `esbuild` (provided by `tsx`/Vite).
- **Drizzle Kit (`drizzle-kit@0.31.11`)**: Uses nested `esbuild@^0.25.4` (or `0.18.20` CLI utilities).
- **Direct `esbuild` Dev Dependency**: Removed from root `package.json` because `esbuild` is not directly imported in application code. Removing the top-level constraint allows both `bun` and `npm` to construct a valid, unconflicted dependency tree.
- **Drizzle ORM SQLite (`drizzle-orm/sqlite-core`)**: Used with Cloudflare D1 via `drizzle-orm/d1`.
- **Wrangler**: Cloudflare Pages + D1 + R2 development and deployment tooling (`wrangler.toml`).
