# Local Building, Running & Testing Guide — FAHAMNI

This document provides a step-by-step walkthrough for building, running, and testing the **FAHAMNI** platform on your local machine using Cloudflare Pages Functions + D1 + R2.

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

## 3. Starting the Local D1 Test Database

FAHAMNI runs against an isolated D1 test database (`SQL_DB_NAME=fahamni_test`).

```bash
# Starts the local D1 test database and Pages Functions dev server
npm run test:db:start
```

> [!NOTE]
> Environment defaults for local development and testing are pre-configured in [`.env.example`](../.env.example). No manual `.env` file setup is needed for standard local development or testing.

---

## 4. Running the Development Server

To run the application locally in development mode:

```bash
npx wrangler pages dev
```

* Open **[http://localhost:8788](http://localhost:8788)** in your browser.
* Pages Functions dev server runs API routes together with Vite Hot Module Replacement (HMR) for frontend components.

---

## 5. Building & Running in Production Mode

To compile the production build and test locally:

```bash
# 1. Compile client assets into dist/
npm run build

# 2. Verify that no backend secrets or oversized bundle chunks exist in dist/
npm run verify:secrets
npm run verify:bundle-budget

# 3. Preview production Pages Functions locally
npx wrangler pages deploy --dry-run
```

---

## 6. Running Test Suites

FAHAMNI contains automated test suites organized by tier:

### A. Run Full QA Suite
```bash
# Provisions fahamni_test D1 database and runs all QA test suites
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
2. `npm run build` — Production Vite + wrangler build.
3. `npm run verify:migrations` — D1 SQL migration verification.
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
