// Focused regression tests for document-storage reconciliation invariants
// fixed during the audit:
//   A. A symlink that is referenced by storage metadata is removed without
//      following its target (and the external target is never deleted).
//   B. Unexpected non-PDF stray files are removed while valid committed PDFs
//      are preserved.
//   C. Reconciliation fails closed (503, no path leak, no mkdir) when the
//      storage root is missing/unmounted.
//
// These are isolated from the large end-to-end harness and encode the exact
// invariants that were broken.

import './helpers/force-test-db.ts';
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setupIsolatedQaDatabase } from '../scripts/qa-db-setup.ts';
import { db } from '../src/db/index.ts';
import {
  DocumentStorageError,
  getDocumentStorageRoot,
  reconcileOrphanedDocumentFiles,
} from '../src/db/documents.ts';
import { sql } from 'drizzle-orm';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`PASS: ${message}`);
  } else {
    failed++;
    console.log(`FAIL: ${message}`);
  }
}

const key = () => `${crypto.randomUUID()}.pdf`;
const sha256 = (b: Buffer | string) =>
  crypto.createHash('sha256').update(b).digest('hex');

async function main() {
  await setupIsolatedQaDatabase();

  const dbNameRes = await db.execute(sql`SELECT current_database() AS db_name`);
  const dbName = String(((dbNameRes.rows as Array<{ db_name?: string }>)[0]?.db_name) ?? '');
  assert(dbName.endsWith('_test'), `runs against isolated test database (${dbName})`);

  const root = getDocumentStorageRoot();
  const createdPaths: string[] = [];

  try {
    // --- A. symlink referenced as a known key: remove link, keep target ---
    {
      const external = path.join(os.tmpdir(), `fahamni-reg-ext-${crypto.randomUUID()}.pdf`);
      const externalBytes = 'external-target-must-survive';
      fs.writeFileSync(external, externalBytes);
      createdPaths.push(external);

      const linkKey = key();
      const linkPath = path.join(root, linkKey);
      fs.symlinkSync(external, linkPath);
      createdPaths.push(linkPath);

      const rec = await reconcileOrphanedDocumentFiles({
        gracePeriodMs: 0,
        queryKnownKeys: async () => [linkKey],
      });

      assert(rec.removedSymlinks.includes(linkKey), 'A: symlink with metadata is removed');
      assert(!fs.existsSync(linkPath), 'A: symlink itself is unlinked (not followed)');
      assert(fs.existsSync(external), 'A: external symlink target is NEVER deleted');
    }

    // --- B. stray non-PDF removed; valid committed PDF preserved ---
    {
      const validKey = key();
      const validBytes = Buffer.from('%PDF-1.4\n% regression valid document\n');
      fs.writeFileSync(path.join(root, validKey), validBytes);
      createdPaths.push(path.join(root, validKey));

      const strayKey = `stray-${crypto.randomUUID()}.txt`;
      fs.writeFileSync(path.join(root, strayKey), 'stray');
      createdPaths.push(path.join(root, strayKey));

      const rec = await reconcileOrphanedDocumentFiles({
        gracePeriodMs: 0,
        queryKnownKeys: async () => [validKey],
      });

      assert(!fs.existsSync(path.join(root, strayKey)), 'B: unexpected non-PDF stray is removed');
      assert(rec.removedOrphanPdfFiles.includes(strayKey), 'B: stray reported as orphaned');
      assert(fs.existsSync(path.join(root, validKey)), 'B: valid committed PDF is preserved');
      assert(!rec.removedOrphanPdfFiles.includes(validKey), 'B: valid PDF is not reported deleted');
    }

    // --- C. missing/unmounted root fails closed, no mkdir, no path leak ---
    {
      const missingRoot = path.join(
        os.tmpdir(),
        `fahamni-reg-missing-${crypto.randomUUID()}`
      );
      let rejected = false;
      let message = '';
      try {
        await reconcileOrphanedDocumentFiles({
          storageRootOverride: missingRoot,
          gracePeriodMs: 0,
        });
      } catch (err) {
        rejected =
          err instanceof DocumentStorageError &&
          err.statusCode === 503 &&
          err.code === 'DOCUMENT_STORAGE_UNAVAILABLE';
        message = err instanceof Error ? err.message : String(err);
      }
      assert(rejected, 'C: reconcile rejects missing root with 503 DOCUMENT_STORAGE_UNAVAILABLE');
      assert(!message.includes(missingRoot), 'C: error message does not leak the raw path');
      assert(!fs.existsSync(missingRoot), 'C: missing root is NOT silently created');
    }
  } finally {
    for (const p of createdPaths) {
      try {
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink() || st.isFile()) fs.unlinkSync(p);
      } catch {
        // ignore
      }
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});