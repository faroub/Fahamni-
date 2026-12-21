import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool, type PoolClient } from 'pg';

import {
  buildPgPoolOrClientConfig,
  resolvePgConnection,
} from '../src/db/connectionConfig.ts';
import {
  createDocumentStorageAdapter,
  createAndVerifyDocumentStorageAdapter,
  DocumentStorageError,
  type DocumentStorageMode,
} from '../src/services/documentStorage.ts';
import { logger } from '../src/lib/logger.ts';

const MIGRATION_ADVISORY_LOCK_ID = 887463202;

interface DocumentRow {
  id: number;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Checksum: string;
  uploadedByUid: string | null;
  visibility: string;
  idempotencyKey: string | null;
  pdfData: Buffer | null;
}

interface MigrationResult {
  totalDocuments: number;
  skippedNoLocalFile: number;
  skippedAlreadyInCloud: number;
  migratedToCloud: number;
  failed: number;
  skippedLocalFileMissing: number;
  entries: Array<{
    id: number;
    storageKey: string;
    status: 'MIGRATED' | 'SKIPPED_NO_LOCAL_FILE' | 'SKIPPED_ALREADY_IN_CLOUD' | 'FAILED' | 'SKIPPED_LOCAL_FILE_MISSING';
    error?: string;
  }>;
}

function createMigrationPgPool(database?: string): Pool {
  const { _meta: _ignored, ...pgConfig } = buildPgPoolOrClientConfig({
    preferUnpooled: true,
    useAdminCreds: true,
    databaseOverride: database,
    defaultLocalhostDb: 'fahamni',
    connectionTimeoutMillis: 10_000,
  });

  return new Pool({
    ...pgConfig,
    max: 3,
  });
}

async function ensureMigrationTrackingTable(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS document_cloud_migration (
      id serial PRIMARY KEY,
      document_id integer NOT NULL UNIQUE,
      storage_key text NOT NULL,
      migrated_at timestamptz NOT NULL DEFAULT now(),
      cloud_mode text NOT NULL,
      cloud_location text NOT NULL,
      size_bytes integer NOT NULL,
      sha256_checksum text NOT NULL,
      etag text,
      version_id text,
      local_file_present boolean NOT NULL DEFAULT false,
      migration_status text NOT NULL DEFAULT 'MIGRATED',
      error_message text
    );
    CREATE INDEX IF NOT EXISTS document_cloud_migration_document_id_idx
      ON document_cloud_migration (document_id);
    CREATE INDEX IF NOT EXISTS document_cloud_migration_storage_key_idx
      ON document_cloud_migration (storage_key);
  `);
}

async function getLocalStorageRoot(): Promise<string> {
  const explicit = (process.env.DOCUMENT_STORAGE_ROOT || '').trim();
  const defaultRoot =
    process.env.VERCEL === '1' ? path.join('/tmp', 'fahamni-documents') : path.join('storage', 'documents');
  return path.resolve(process.cwd(), explicit || defaultRoot);
}

function localFilePath(root: string, storageKey: string): string {
  return path.resolve(root, storageKey);
}

async function fetchAllDocuments(pool: Pool): Promise<DocumentRow[]> {
  const result = await pool.query<DocumentRow>(`
    SELECT
      id,
      storage_key AS "storageKey",
      original_filename AS "originalFilename",
      mime_type AS "mimeType",
      size_bytes AS "sizeBytes",
      sha256_checksum AS "sha256Checksum",
      uploaded_by_uid AS "uploadedByUid",
      visibility,
      idempotency_key AS "idempotencyKey",
      pdf_data AS "pdfData"
    FROM documents
    ORDER BY id ASC
  `);
  return result.rows;
}

async function recordMigrationResult(
  client: { query: (text: string, params?: unknown[]) => Promise<unknown> },
  entry: {
    documentId: number;
    storageKey: string;
    cloudMode: string;
    cloudLocation: string;
    sizeBytes: number;
    sha256Checksum: string;
    etag?: string | null;
    versionId?: string | null;
    localFilePresent: boolean;
    migrationStatus: string;
    errorMessage?: string | null;
  }
): Promise<void> {
  await client.query(
    `
    INSERT INTO document_cloud_migration (
      document_id, storage_key, cloud_mode, cloud_location, size_bytes,
      sha256_checksum, etag, version_id, local_file_present,
      migration_status, error_message
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    ON CONFLICT (document_id) DO UPDATE SET
      storage_key = EXCLUDED.storage_key,
      cloud_mode = EXCLUDED.cloud_mode,
      cloud_location = EXCLUDED.cloud_location,
      size_bytes = EXCLUDED.size_bytes,
      sha256_checksum = EXCLUDED.sha256_checksum,
      etag = EXCLUDED.etag,
      version_id = EXCLUDED.version_id,
      local_file_present = EXCLUDED.local_file_present,
      migration_status = EXCLUDED.migration_status,
      error_message = EXCLUDED.error_message,
      migrated_at = now()
    `,
    [
      entry.documentId,
      entry.storageKey,
      entry.cloudMode,
      entry.cloudLocation,
      entry.sizeBytes,
      entry.sha256Checksum,
      entry.etag ?? null,
      entry.versionId ?? null,
      entry.localFilePresent,
      entry.migrationStatus,
      entry.errorMessage ?? null,
    ]
  );
}

async function main(): Promise<void> {
  const targetDb = (process.env.SQL_DB_NAME || '').trim().endsWith('_test')
    ? process.env.SQL_DB_NAME!.trim()
    : (process.env.SQL_DB_NAME_TEST || 'fahamni_test').trim();

  const pool = createMigrationPgPool(targetDb);
  let client: PoolClient | null = null;

  try {
    client = await pool.connect();
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_ID]);

    await ensureMigrationTrackingTable(client);

    // Verify cloud storage is writable before migrating anything
    const storageMode = (process.env.DOCUMENT_STORAGE_MODE || 's3').trim().toLowerCase() as DocumentStorageMode;
    if (storageMode !== 's3') {
      throw new Error(
        `Refusing to migrate to cloud: DOCUMENT_STORAGE_MODE must be "s3", got "${storageMode}". Set DOCUMENT_STORAGE_MODE=s3 and configure S3_BUCKET/S3_REGION before running this migration.`
      );
    }

    let cloudAdapter: ReturnType<typeof createDocumentStorageAdapter>;
    try {
      const { adapter, health } = await createAndVerifyDocumentStorageAdapter('s3');
      cloudAdapter = adapter;
      logger.info('document_cloud_migration_verified', {
        mode: health.mode,
        bucket: health.rootOrBucket,
        details: health.details,
      });
    } catch (err) {
      throw new Error(
        `Cloud storage verification failed: ${err instanceof Error ? err.message : String(err)}. Cannot proceed with migration.`
      );
    }

    const documents = await fetchAllDocuments(pool);
    const localRoot = await getLocalStorageRoot();

    const result: MigrationResult = {
      totalDocuments: documents.length,
      skippedNoLocalFile: 0,
      skippedAlreadyInCloud: 0,
      migratedToCloud: 0,
      failed: 0,
      skippedLocalFileMissing: 0,
      entries: [],
    };

    const alreadyMigrated = new Set<string>();
    const existingMigration = await client!.query(
      `SELECT storage_key FROM document_cloud_migration WHERE migration_status = 'MIGRATED'`,
      []
    );
    for (const row of existingMigration.rows) {
      alreadyMigrated.add(String(row.storage_key));
    }

    for (const doc of documents) {
      const entryBase = {
        id: doc.id,
        storageKey: doc.storageKey,
      };

      // Skip if already migrated
      if (alreadyMigrated.has(doc.storageKey)) {
        result.skippedAlreadyInCloud += 1;
        result.entries.push({
          ...entryBase,
          status: 'SKIPPED_ALREADY_IN_CLOUD',
        });
        continue;
      }

      const localPath = localFilePath(localRoot, doc.storageKey);

      let localFilePresent = false;
      let localBuffer: Buffer | null = null;

      try {
        if (fs.existsSync(localPath)) {
          const stat = fs.statSync(localPath);
          if (stat.isFile() && !stat.isSymbolicLink()) {
            localFilePresent = true;
            localBuffer = fs.readFileSync(localPath);
          }
        }
      } catch {
        // File read error treated as not present
      }

      if (!localFilePresent) {
        result.skippedLocalFileMissing += 1;
        result.entries.push({
          ...entryBase,
          status: 'SKIPPED_LOCAL_FILE_MISSING',
        });

        // Record the skip in tracking table
        await recordMigrationResult(client!, {
          documentId: doc.id,
          storageKey: doc.storageKey,
          cloudMode: 's3',
          cloudLocation: '',
          sizeBytes: doc.sizeBytes,
          sha256Checksum: doc.sha256Checksum,
          localFilePresent: false,
          migrationStatus: 'SKIPPED_LOCAL_FILE_MISSING',
          errorMessage: 'No local file found in storage root',
        });
        continue;
      }

      // Verify local file integrity before uploading
      const actualSha256 = crypto.createHash('sha256').update(localBuffer!).digest('hex');
      if (actualSha256 !== doc.sha256Checksum) {
        result.failed += 1;
        result.entries.push({
          ...entryBase,
          status: 'FAILED',
          error: `Local file SHA-256 (${actualSha256}) does not match DB record (${doc.sha256Checksum})`,
        });
        await recordMigrationResult(client!, {
          documentId: doc.id,
          storageKey: doc.storageKey,
          cloudMode: 's3',
          cloudLocation: '',
          sizeBytes: doc.sizeBytes,
          sha256Checksum: doc.sha256Checksum,
          localFilePresent: true,
          migrationStatus: 'FAILED',
          errorMessage: 'SHA-256 checksum mismatch between local file and DB record',
        });
        continue;
      }

      // Upload to cloud storage
      try {
        const putResult = await cloudAdapter.put({
          storageKey: doc.storageKey,
          buffer: localBuffer!,
          contentType: doc.mimeType,
          expectedSha256: doc.sha256Checksum,
        });

        result.migratedToCloud += 1;
        result.entries.push({
          ...entryBase,
          status: 'MIGRATED',
        });

        await recordMigrationResult(client!, {
          documentId: doc.id,
          storageKey: doc.storageKey,
          cloudMode: 's3',
          cloudLocation: `${cloudAdapter.rootOrBucket}/${doc.storageKey}`,
          sizeBytes: putResult.sizeBytes,
          sha256Checksum: putResult.sha256Checksum,
          etag: putResult.etag ?? null,
          versionId: putResult.versionId ?? null,
          localFilePresent: true,
          migrationStatus: 'MIGRATED',
          errorMessage: null,
        });

        logger.info('document_migrated_to_cloud', {
          documentId: doc.id,
          storageKey: doc.storageKey,
          sizeBytes: putResult.sizeBytes,
          sha256Prefix: putResult.sha256Checksum.slice(0, 12),
        });
      } catch (err) {
        result.failed += 1;
        const errorMessage = err instanceof Error ? err.message : String(err);
        result.entries.push({
          ...entryBase,
          status: 'FAILED',
          error: errorMessage,
        });

        await recordMigrationResult(client!, {
          documentId: doc.id,
          storageKey: doc.storageKey,
          cloudMode: 's3',
          cloudLocation: '',
          sizeBytes: doc.sizeBytes,
          sha256Checksum: doc.sha256Checksum,
          localFilePresent: true,
          migrationStatus: 'FAILED',
          errorMessage,
        });

        logger.error('document_cloud_migration_failed', {
          documentId: doc.id,
          storageKey: doc.storageKey,
          error: errorMessage,
        });
      }
    }

    // Summary report
    console.log('\n================================================================================');
    console.log('[DOCUMENT CLOUD MIGRATION] Summary');
    console.log('================================================================================');
    console.log(`  Total documents:     ${result.totalDocuments}`);
    console.log(`  Migrated to cloud:   ${result.migratedToCloud}`);
    console.log(`  Skipped (no local):  ${result.skippedLocalFileMissing}`);
    console.log(`  Skipped (already):   ${result.skippedAlreadyInCloud}`);
    console.log(`  Failed:              ${result.failed}`);
    console.log('================================================================================');

    if (result.failed > 0) {
      console.log('\nFailed migrations:');
      for (const entry of result.entries.filter((e) => e.status === 'FAILED')) {
        console.log(`  - doc #${entry.id} (${entry.storageKey}): ${entry.error}`);
      }
      process.exit(1);
    }

    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_ID]);
  } catch (err) {
    console.error('[DOCUMENT CLOUD MIGRATION] Fatal:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  } finally {
    if (client) {
      client.release();
    }
    await pool.end().catch(() => undefined);
  }
}

const isDirect =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirect) {
  main().catch((err) => {
    console.error('[DOCUMENT CLOUD MIGRATION] Unhandled error:', err);
    process.exit(1);
  });
}

export { createMigrationPgPool, fetchAllDocuments, recordMigrationResult, type MigrationResult, type DocumentRow };
