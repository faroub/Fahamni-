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

---

## Dependency Graph & Peer Resolution Architecture

- **Vite 8 & `@tailwindcss/vite`**: Expect `esbuild@^0.27.0 || ^0.28.0` (provided transitively by `tsx` / `esbuild@0.28.x`).
- **Drizzle Kit (`drizzle-kit@0.31.11`)**: Uses nested `esbuild@^0.25.4` (or `0.18.20` CLI utilities).
- **Direct `esbuild` Dev Dependency**: Removed from root `package.json` because `esbuild` is not directly imported in application code. Removing the top-level constraint allows both `bun` and `npm` to construct a valid, unconflicted dependency tree.
