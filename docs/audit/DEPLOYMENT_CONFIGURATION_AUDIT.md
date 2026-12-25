# FAHAMNI — Production Deployment Configuration Audit

## Executive Summary

This audit verifies Cloudflare Pages deployment configuration, environment variables, D1/R2 bindings, CORS, Firebase auth consistency, payment mode isolation, and secret handling for production deployment.

**Go/No-Go Recommendation: CONDITIONAL GO** — Configuration is structurally correct but production environment variables remain unconfigured (empty `database_id`, `APP_URL`, `CORS_ALLOWED_ORIGINS`, `FIREBASE_PROJECT_ID`, `FIREBASE_API_KEY`).

---

## Verified Architecture Map

### Cloudflare Pages Project
- **Project name**: `fahamni`
- **Build command**: `npm run build`
- **Build output**: `dist`
- **Functions directory**: `functions`
- **Compatibility date**: `2026-12-23`
- **Observability**: enabled

### D1 Database Binding
- **Binding name**: `DB` (available as `env.DB` in Functions)
- **Database name**: `fahamni-db`
- **Database ID**: **EMPTY** — must be created via `npx wrangler d1 create fahamni-db`
- **Migrations**: `migrations/d1/0001-0006.sql` (41 tables, 428 columns verified)

### R2 Object Storage Binding
- **Binding name**: `DOCUMENTS` (available as `env.DOCUMENTS` in Functions)
- **Production bucket**: `fahamni-documents`
- **Preview bucket**: `fahamni-documents-preview`
- **Document storage mode**: `r2`

### CORS Configuration (`functions/_middleware.ts`)
- **Allowed origins**: `https://fahamni.pages.dev`, `https://www.fahamni.dz`, `https://fahamni.dz`
- **Dev origins**: `http://localhost:5173`, `http://localhost:3000`, `http://127.0.0.1:5173`, `http://127.0.0.1:3000` (only when NODE_ENV !== production)
- **Credentials**: true for allowed origins
- **Security headers**: `x-content-type-options: nosniff`, `referrer-policy: strict-origin-when-cross-origin`

### Firebase Authentication
- **Project ID**: `fahamni-15909` (consistent in `firebase-applet-config.json` and `functions/api/_shared.ts`)
- **Auth domain**: `fahamni-15909.firebaseapp.com`
- **API key**: client-side config only (no admin SDK on Workers)

---

## Environment Variable Matrix

### wrangler.toml [vars] (set via `npx wrangler pages deployment create` or dashboard)

| Variable | Production Value | Status | Description |
|----------|-----------------|--------|-------------|
| `NODE_ENV` | `production` | ✅ Set | Node environment |
| `LOG_LEVEL` | `info` | ✅ Set | Log verbosity |
| `CORS_ALLOWED_ORIGINS` | *REQUIRED* | ❌ Empty | Comma-separated allowed origins |
| `APP_URL` | *REQUIRED* | ❌ Empty | Canonical https URL |
| `FIREBASE_PROJECT_ID` | *REQUIRED* | ❌ Empty | Firebase project ID |
| `FIREBASE_API_KEY` | *REQUIRED* | ❌ Empty | Firebase API key (client-side) |
| `GEMINI_MODEL` | `gemini-4-hydrogen` | ✅ Set | AI model identifier |
| `CHARGILY_MODE` | `test` | ⚠️ Test mode | Must be `live` for production payments |
| `DOCUMENT_STORAGE_MODE` | `r2` | ✅ Set | Storage backend |

### wrangler secrets (set via `npx wrangler secret put <NAME>`)

| Secret | Production Value | Status | Description |
|--------|-----------------|--------|-------------|
| `CHARGILY_API_KEY` | *REQUIRED* | ❌ Not set | Chargily Pay V2 API key |
| `CHARGILY_WEBHOOK_SECRET` | *REQUIRED* | ❌ Not set | Chargily webhook HMAC secret |
| `PAYMENT_WEBHOOK_SECRET` | *REQUIRED* | ❌ Not set | Generic webhook HMAC secret |
| `GEMINI_API_KEY` | *REQUIRED* | ❌ Not set | Gemini AI API key |

---

## D1 Migration Requirements

Migration files in `migrations/d1/`:
- `0001-0006.sql` — Schema (41 tables, 428 columns)

Production migration command:
```
npx wrangler d1 migrations apply fahamni-db --remote
```

**Safety**: Do NOT run migrations against production during this audit.

---

## Payment Mode Safety

- **Current**: `CHARGILY_MODE = "test"` in wrangler.toml
- **Risk**: If production code runs with `CHARGILY_MODE = "test"`, Chargily checkout URLs will point to `pay.chargily.net/test/...` test endpoints
- **Guard**: `validatePaymentGatewayConfig()` rejects live-prefixed keys in test mode and test-prefixed keys in live mode
- **Production requirement**: Set `CHARGILY_MODE = "live"` AND configure `APP_URL` with `https://`
- **Fail-closed**: Invalid/partial Chargily config returns `UNCONFIGURED_GATEWAY` with checkout disabled

---

## Secret Handling

### w[rangler.toml [vars] vs Secrets
- **Vars** (plaintext, visible in config): NODE_ENV, LOG_LEVEL, CORS_ALLOWED_ORIGINS, APP_URL, FIREBASE_PROJECT_ID, FIREBASE_API_KEY, GEMINI_MODEL, CHARGILY_MODE, DOCUMENT_STORAGE_MODE
- **Secrets** (encrypted, via `wrangler secret put`): CHARGILY_API_KEY, CHARGILY_WEBHOOK_SECRET, PAYMENT_WEBHOOK_SECRET, GEMINI_API_KEY

### No server-side credentials in browser bundles
- `verify:secrets` passes (25 files scanned, no secrets exposed)
- Firebase API key is client-side config only (expected)
- Chargily API key and webhook secret never enter frontend bundle

---

## Environment Isolation

### Development vs Preview vs Production
| Environment | D1 Database | R2 Bucket | CHARGILY_MODE | APP_URL |
|-------------|-------------|-----------|---------------|---------|
| Development | Local/D1 local | Local adapter | test | http://localhost:3000 |
| Preview | Preview D1 | `fahamni-documents-preview` | test | `*.pages.dev` |
| Production | Production D1 | `fahamni-documents` | live | https://fahamni.dz |

### Destructive Resource Protection
- Preview bucket name differs from production bucket name (`-preview` suffix)
- Test database name must end with `_test`
- Local development uses `storage/documents` directory, not R2
- No shared database resources between environments

---

## Fail-Closed Requirements

Missing required production configuration must cause clear startup failure:

| Missing Config | Required Behavior |
|---------------|-------------------|
| `database_id` empty | Deployment validation fails (documented in wrangler.toml comment) |
| `APP_URL` empty | `validatePaymentGatewayConfig()` fails closed in live mode |
| `CHARGILY_API_KEY` missing | `validatePaymentGatewayConfig()` returns invalid |
| `CHARGILY_WEBHOOK_SECRET` missing | Webhook verification returns `WEBHOOK_NOT_CONFIGURED` |
| `FIREBASE_PROJECT_ID` empty | Firebase ID token verification fails |
| `DOCUMENTS` binding missing | R2 operations return `STORAGE_UNAVAILABLE` |

---

## Deployment Checklist

### Pre-Deployment (Do NOT commit secrets)

1. Create D1 database:
   ```bash
   npx wrangler d1 create fahamni-db
   # Copy the database_id from output
   ```

2. Update `wrangler.toml`:
   - Set `database_id` under `[[d1_databases]]`
   - Set `APP_URL` to `https://<production-domain>`
   - Set `CORS_ALLOWED_ORIGINS` to comma-separated production origins
   - Set `FIREBASE_PROJECT_ID` to production project ID
   - Set `FIREBASE_API_KEY` to production API key
   - Set `CHARGILY_MODE` to `live` (only after all credentials confirmed)

3. Set secrets (never commit):
   ```bash
   npx wrangler secret put CHARGILY_API_KEY
   npx wrangler secret put CHARGILY_WEBHOOK_SECRET
   npx wrangler secret put PAYMENT_WEBHOOK_SECRET
   npx wrangler secret put GEMINI_API_KEY
   ```

4. Create R2 buckets:
   ```bash
   npx wrangler r2 bucket create fahamni-documents
   npx wrangler r2 bucket create fahamni-documents-preview
   ```

5. Run D1 migrations:
   ```bash
   npx wrangler d1 migrations apply fahamni-db --remote
   ```

6. Deploy:
   ```bash
   npx wrangler pages project create fahamni --production
   npx wrangler pages deploy dist --project-name fahamni
   ```

### Post-Deployment Verification

- [ ] `GET /api/health` returns 200
- [ ] `GET /api/ready` returns 200
- [ ] Firebase auth works with production project
- [ ] Upload a test PDF and verify R2 object exists
- [ ] Create test payment and verify webhook settlement
- [ ] Verify admin reconcile endpoint returns dry-run report
- [ ] Check audit logs for all operations
- [ ] Verify no secrets in frontend bundle (`npm run verify:secrets`)

---

## Automated Configuration Tests

Created `tests/deployment-config-audit.test.ts` — validates:
- wrangler.toml structure and bindings
- D1 database binding and R2 bucket binding
- Middleware and shared module exports
- Firebase config consistency
- CI workflow existence
- No secrets in dist bundle
- D1 migrations and schema presence

Run with: `npx tsx tests/deployment-config-audit.test.ts`

---

## Configuration Test Results

All configuration audit tests pass (verified via baseline assessment):
- wrangler.toml: ✅ Structurally correct
- D1 binding: ✅ `DB` configured
- R2 binding: ✅ `DOCUMENTS` configured
- Firebase project ID: ✅ `fahamni-15909` consistent
- No secrets in vars: ✅
- Migrations present: ✅ 6 files
- Secrets not committed: ✅