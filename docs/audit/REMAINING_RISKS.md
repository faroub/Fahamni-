# FAHAMNI — Remaining Operational & Architectural Risks (PROMPT 9)

**Date:** 2026-11-30  
**Repository:** `faroub/Fahamni-`

All **P0**, **P1**, **P2**, and **P3** code-level defects discovered during the engineering audit have been remediated and verified by automated tests. The items below represent ongoing operational and infrastructure considerations that must be managed as part of production deployment and lifecycle operations.

---

## 1. Operational & Infrastructure Considerations

### 1.1 Shared Object Storage for Multi-Replica PDF Uploads
- **Context:** Uploaded exam PDFs are validated, SHA-256 fingerprinted, and stored under `DOCUMENT_STORAGE_ROOT` (`storage/documents/`) with metadata and integrity hashes in PostgreSQL (`documents` table).
- **Operational Risk:** In a multi-replica stateless container deployment (e.g., multiple Cloud Run instances without a shared volume), a PDF uploaded to Replica A's local ephemeral disk would not be readable on Replica B unless `DOCUMENT_STORAGE_ROOT` is backed by a shared POSIX mount (e.g., Cloud Filestore / GCS FUSE).
- **Mitigation:** Mount a shared persistent volume at `DOCUMENT_STORAGE_ROOT` in multi-replica production environments, and keep the scheduled `reconcileDocumentStorageOrphans()` job enabled to detect any storage-vs-DB drift.

### 1.2 Reviewed Transitive Dependency Advisories Expiration (`2027-03-31`)
- **Context:** `scripts/audit-dependencies.ts` (`npm run audit:deps`) enforces a time-bounded exception policy (`expiresOn: '2027-03-31'`) for 3 non-exploitable transitive advisories (`GHSA-m9gg-hp2v-232j` on `@grpc/grpc-js` via `@firebase/firestore`, `GHSA-67mh-4wv8-2f99` on dev-only `esbuild` via `drizzle-kit`, and `GHSA-g3hv-75wg-m249` on test-only `minimatch` via `c8`).
- **Operational Risk:** If upstream packages are not updated before `2027-03-31`, `npm run audit:deps` will fail CI by design to force a security re-review.
- **Mitigation:** Merge weekly `.github/dependabot.yml` updates as upstream Firebase JS SDK and `drizzle-kit` publish updated transitive ranges.

### 1.3 External Service Availability (Gemini API & Chargily Pay Gateway)
- **Context:** AI tutoring/grading depends on Google Gemini (`gemini-2.5-flash`) and external DZD checkout depends on Chargily Pay V2.
- **Operational Risk:** Upstream regional outages or latency spikes in Gemini or Chargily can temporarily prevent live AI completions or external checkout session creation.
- **Mitigation:** Both integrations now enforce strict timeouts (`10s` on Chargily checkout via `AbortController`), transactional AI quota release on failure (`executeWithAiQuota`), and structured HTTP `502`/`503` user-facing error recovery without losing student input or charging quota/wallet balances.
