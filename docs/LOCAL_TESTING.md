# Local Building, Running & Testing Guide — FAHAMNI

This document provides a step-by-step walkthrough for building, running, and testing **FAHAMNI** locally. There are two local modes: (a) the previous/alternate Express + PostgreSQL runtime via `npm run dev` (uses `.env`), and (b) Cloudflare Pages Functions + D1 + R2 via `npx wrangler pages dev` (uses bindings and `.dev.vars`). The automated QA suite provisions an isolated PostgreSQL `fahamni_test` database.

---

## 1. Prerequisites

Before starting, ensure you have the following installed on your machine:
* **Node.js**: v20+ or **Bun**: v1.1+ (recommended)
* **Wrangler CLI**: `npm install -g wrangler` (for local D1 + Pages Functions development)
* **Git**

---

## 2. Installation

Clone the repository and install dependencies using Bun or npm:

```bash
# Recommended (Bun):
bun install --frozen-lockfile

# Alternative (npm):
npm install
```

> [!IMPORTANT]
> **Peer Dependency Resolution**: Do not use `--legacy-peer-deps`. Clean installation is enforced in local testing and CI.

---

## 3. Starting the local PostgreSQL test database

Database-backed tests use an isolated PostgreSQL `fahamni_test` database (the name must end in `_test`). `npm run test:db:start` starts the Docker Compose PostgreSQL container (`docker-compose.test.yml`, service `postgres-test`); it does **not** start D1 or the Pages dev server.

```bash
npm run test:db:start
```

For local Cloudflare/D1 development, use `npx wrangler pages dev` with your D1/R2 bindings and `.dev.vars` (or `wrangler` local D1); that is a separate local mode from the PostgreSQL test container.

> [!NOTE]
> Defaults for the local Express/PostgreSQL runtime are documented in [`.env.example`](../.env.example). Cloudflare configuration uses `wrangler.toml` bindings/vars and secrets, not this `.env`.

---

## 4. Running the development server

**Previous/alternate runtime (Express + PostgreSQL):**
```bash
npm run dev
# http://localhost:3000
```
This runs `server.ts` against PostgreSQL using `.env`.

**Cloudflare Pages Functions + D1 + R2 (local):**
```bash
npx wrangler pages dev
# http://localhost:8788
```
This serves the Functions and static assets locally with bindings; provide `.dev.vars`/bindings for secrets and D1/R2.

---

## 5. Building & Running in Production Mode

To compile the production build and test locally:

```bash
# 1. Compile client assets into dist/
npm run build

# 2. Verify that no backend secrets or oversized bundle chunks exist in dist/
npm run verify:secrets
npm run verify:bundle-budget

# 3. Preview locally (Functions + static)
npx wrangler pages dev
# (frontend only: npm run preview)
```

---

## 6. Running Test Suites

FAHAMNI contains automated test suites organized by tier:

### A. Run Full QA Suite
```bash
# Provisions the PostgreSQL fahamni_test database and runs all QA test suites
npm test
```

### B. Run Individual Test Tiers
```bash
# In-memory React UI, router, and browser storage tests (no D1 needed)
npm run test:frontend

# Domain security, financial verification, repository, and database unit tests
npm run test:unit

# Pages Functions API integration tests
npm run test:api

# Critical multi-step student & administrator E2E workflows
npm run test:e2e

# Playwright Chromium browser E2E workflows (Desktop 1280x800 & Mobile Pixel 5)
npm run test:browser

# Full QA suite with V8 code coverage reports (c8)
npm run test:coverage
```

### C. Run a Single Test File (Debugging)
```bash
SQL_DB_NAME=fahamni_test NODE_ENV=test SCHEDULER_ENABLED=false GEMINI_API_KEY=qa-mock-key npx tsx tests/financial-security.test.ts
```

### D. Complete Local CI Gate
```bash
# Runs the full CI validation pipeline
npm run ci
```

The `npm run ci` command executes all CI validation stages sequentially:
1. `npm run lint` — TypeScript static type-checking (`tsc --noEmit`).
2. `npm run build` — Production Vite frontend build (`dist`).
3. `npm run verify:migrations` — PostgreSQL migration verification on a fresh database (not D1 SQL).
4. `npm run verify:secrets` — Secret scanner ensuring zero keys in `dist/`.
5. `npm run verify:bundle-budget` — Bundle size budget enforcement.
6. `npm run audit:deps` — Dependency vulnerability audit gate.
7. `npm run test:coverage` — Full QA suite with c8 V8 coverage reporting.
8. `npm run test:browser` — Playwright Chromium browser E2E workflow suite.

---

## 7. Stopping the Database Container

When you are done testing or developing:

```bash
npm run test:db:stop
```
