import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  ensureQaEnvironmentDefaults,
  initializeQaEnvironmentAndPreflight,
  setupIsolatedQaDatabase,
} from '../scripts/qa-db-setup.ts';

ensureQaEnvironmentDefaults();

import { db } from '../src/db/index.ts';
import {
  createDocumentStorageAdapter,
  createAndVerifyDocumentStorageAdapter,
  DocumentStorageAdapter,
  DocumentStorageError,
  type DocumentStorageMode,
  type GetResult,
  type ListResult,
  type PutResult,
  type StreamResult,
} from '../src/services/documentStorage.ts';
import { validateStartupEnvironment } from '../src/lib/envConfig.ts';

const trackedTempDirs = new Set<string>();

function makeTempStorageRoot(): string {
  const rootPath = fs.mkdtempSync(path.join(os.tmpdir(), 'fahamni-storage-abs-'));
  trackedTempDirs.add(rootPath);
  return rootPath;
}

function makeValidPdfBuffer(label = 'FAHAMNI Storage Abstraction Test'): Buffer {
  const content = `BT /F1 12 Tf 48 760 Td (${label.replace(/[()\\]/g, '')}) Tj ET`;
  const pdf = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >> endobj`,
    `4 0 obj << /Length ${content.length} >> stream\n${content}\nendstream endobj`,
    'trailer << /Root 1 0 R >>',
    '%%EOF',
  ].join('\n');
  return Buffer.from(pdf, 'utf8');
}

async function cleanupTempDirs() {
  for (const tmpDir of trackedTempDirs) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/* ------------------------------------------------------------------ */
/* Local filesystem adapter tests                                     */
/* ------------------------------------------------------------------ */

async function testLocalAdapterPutGetDelete() {
  const root = makeTempStorageRoot();
  process.env.DOCUMENT_STORAGE_ROOT = root;
  try {
    const adapter = createDocumentStorageAdapter('single_replica_local', { localRoot: root }) as DocumentStorageAdapter & { rootOrBucket: string };
    assert.equal(adapter.mode, 'single_replica_local');
    assert.equal(adapter.rootOrBucket, root);

    // verifyWritable
    const health = await adapter.verifyWritable();
    assert.equal(health.writable, true);
    assert.equal(health.mode, 'single_replica_local');

    // put
    const buffer = makeValidPdfBuffer('Put-Get-Delete Test');
    const storageKey = `${crypto.randomUUID()}.pdf`;
    const putResult: PutResult = await adapter.put({
      storageKey,
      buffer,
      contentType: 'application/pdf',
    });
    assert.equal(putResult.storageKey, storageKey);
    assert.equal(putResult.sizeBytes, buffer.length);
    assert.equal(putResult.sha256Checksum.length, 64);

    // file exists on disk
    const filePath = path.join(root, storageKey);
    assert.equal(fs.existsSync(filePath), true);

    // exists
    assert.equal(await adapter.exists({ storageKey }), true);
    assert.equal(await adapter.exists({ storageKey: `${crypto.randomUUID()}.pdf` }), false);

    // get
    const getResult: GetResult = await adapter.get({
      storageKey,
      expectedSha256: putResult.sha256Checksum,
      expectedSizeBytes: buffer.length,
    });
    assert.equal(getResult.storageKey, storageKey);
    assert.equal(getResult.sizeBytes, buffer.length);
    assert.equal(getResult.sha256Checksum, putResult.sha256Checksum);
    assert.equal(getResult.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

    // getStream
    const streamResult: StreamResult = await adapter.getStream({
      storageKey,
      expectedSha256: putResult.sha256Checksum,
      expectedSizeBytes: buffer.length,
    });
    assert.equal(streamResult.storageKey, storageKey);
    assert.equal(streamResult.sizeBytes, buffer.length);
    const streamChunks: Buffer[] = [];
    const stream = streamResult.createReadStream();
    for await (const chunk of stream) {
      streamChunks.push(Buffer.from(chunk));
    }
    assert.equal(Buffer.concat(streamChunks).toString('ascii'), buffer.toString('ascii'));

    // delete
    const deleted = await adapter.delete({ storageKey });
    assert.equal(deleted, true);
    assert.equal(fs.existsSync(filePath), false);
    assert.equal(await adapter.exists({ storageKey }), false);

    // delete non-existent returns false
    const deletedAgain = await adapter.delete({ storageKey });
    assert.equal(deletedAgain, false);

    // list
    const storageKey2 = `${crypto.randomUUID()}.pdf`;
    const storageKey3 = `${crypto.randomUUID()}.pdf`;
    await adapter.put({ storageKey: storageKey2, buffer: makeValidPdfBuffer('List Test 2') });
    await adapter.put({ storageKey: storageKey3, buffer: makeValidPdfBuffer('List Test 3') });
    const listResult: ListResult = await adapter.list({});
    assert.ok(listResult.entries.some((e) => e.storageKey === storageKey2));
    assert.ok(listResult.entries.some((e) => e.storageKey === storageKey3));
    assert.equal(listResult.isTruncated, false);

    // cleanup list entries
    await adapter.delete({ storageKey: storageKey2 });
    await adapter.delete({ storageKey: storageKey3 });

    return 'Local adapter put/get/delete/stream/exists/list verified';
  } finally {
    delete process.env.DOCUMENT_STORAGE_ROOT;
    fs.rmSync(root, { recursive: true, force: true });
    trackedTempDirs.delete(root);
  }
}

async function testLocalAdapterInvalidStorageKey() {
  const root = makeTempStorageRoot();
  process.env.DOCUMENT_STORAGE_ROOT = root;
  try {
    const adapter = createDocumentStorageAdapter('single_replica_local', { localRoot: root });

    const badKeys = [
      '../etc/passwd',
      '..\\..\\Windows\\system.ini',
      'subdir/deadbeef.pdf',
      'deadbeef.pdf\0.png',
      '',
      '.hidden.pdf',
    ];
    for (const key of badKeys) {
      await assert.rejects(
        adapter.put({ storageKey: key as string, buffer: Buffer.from('x') }),
        (err: unknown) => err instanceof DocumentStorageError && err.code === 'INVALID_STORAGE_KEY'
      );
    }

    return 'Invalid storage keys rejected';
  } finally {
    delete process.env.DOCUMENT_STORAGE_ROOT;
    fs.rmSync(root, { recursive: true, force: true });
    trackedTempDirs.delete(root);
  }
}

async function testLocalAdapterGetMissing() {
  const root = makeTempStorageRoot();
  process.env.DOCUMENT_STORAGE_ROOT = root;
  try {
    const adapter = createDocumentStorageAdapter('single_replica_local', { localRoot: root });

    await assert.rejects(
      adapter.get({ storageKey: `${crypto.randomUUID()}.pdf` }),
      (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_FILE_MISSING'
    );

    await assert.rejects(
      adapter.getStream({ storageKey: `${crypto.randomUUID()}.pdf` }),
      (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_FILE_MISSING'
    );

    return 'Get missing file returns 404';
  } finally {
    delete process.env.DOCUMENT_STORAGE_ROOT;
    fs.rmSync(root, { recursive: true, force: true });
    trackedTempDirs.delete(root);
  }
}

async function testLocalAdapterVerifyWritableFailsOnMissingDir() {
  const root = path.join(os.tmpdir(), `fahamni-nonexistent-${crypto.randomUUID()}`);
  try {
    const adapter = createDocumentStorageAdapter('single_replica_local', { localRoot: root });
    await assert.rejects(
      adapter.verifyWritable({ requirePreexistingDir: true }),
      (err: unknown) => err instanceof DocumentStorageError && err.statusCode === 503
    );
    assert.equal(fs.existsSync(root), false, 'verifyWritable must not create missing dir');
    return 'Verify writable fails on missing dir without creating it';
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
    trackedTempDirs.delete(root);
  }
}

/* ------------------------------------------------------------------ */
/* Factory function tests                                             */
/* ------------------------------------------------------------------ */

async function testFactoryDefaultMode() {
  const root = makeTempStorageRoot();
  process.env.DOCUMENT_STORAGE_ROOT = root;
  try {
    // No mode specified -> defaults to single_replica_local from env or default
    const adapter = createDocumentStorageAdapter(undefined, { localRoot: root });
    assert.equal(adapter.mode, 'single_replica_local');
    return 'Factory defaults to single_replica_local';
  } finally {
    delete process.env.DOCUMENT_STORAGE_ROOT;
    fs.rmSync(root, { recursive: true, force: true });
    trackedTempDirs.delete(root);
  }
}

async function testFactorySharedPosixMode() {
  const root = makeTempStorageRoot();
  process.env.DOCUMENT_STORAGE_MODE = 'shared_posix';
  process.env.DOCUMENT_STORAGE_ROOT = root;
  try {
    const adapter = createDocumentStorageAdapter();
    assert.equal(adapter.mode, 'shared_posix');
    return 'Factory respects shared_posix mode from env';
  } finally {
    delete process.env.DOCUMENT_STORAGE_MODE;
    delete process.env.DOCUMENT_STORAGE_ROOT;
    fs.rmSync(root, { recursive: true, force: true });
    trackedTempDirs.delete(root);
  }
}

async function testFactoryS3ModeMissingBucket() {
  process.env.DOCUMENT_STORAGE_MODE = 's3';
  // Don't set S3_BUCKET
  try {
    assert.throws(
      () => createDocumentStorageAdapter('s3'),
      (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_STORAGE_UNAVAILABLE'
    );
    return 'S3 mode without bucket throws';
  } finally {
    delete process.env.DOCUMENT_STORAGE_MODE;
  }
}

/* ------------------------------------------------------------------ */
/* EnvConfig validation tests for s3 mode                             */
/* ------------------------------------------------------------------ */

async function testEnvConfigS3ModeValidation() {
  const baseProdEnv: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    PORT: '3000',
    APP_URL: 'https://fahamni.example.dz',
    SQL_HOST: '10.0.0.5',
    SQL_USER: 'fahamni_app',
    SQL_PASSWORD: 'strong_production_password_1234',
    SQL_DB_NAME: 'fahamni_prod',
    SQL_SSL: 'require',
    GEMINI_API_KEY: 'AIzaSyProdDummyKeyForValidationOnly123456',
  };

  // s3 mode without S3_BUCKET must fail
  assert.throws(
    () =>
      validateStartupEnvironment(
        {
          ...baseProdEnv,
          DOCUMENT_STORAGE_MODE: 's3',
          DEPLOYMENT_REPLICAS: '1',
        },
        { requireDistIndex: false }
      ),
    (err: unknown) => err instanceof Error && err.message.includes('S3_BUCKET is required')
  );

  // s3 mode with S3_BUCKET succeeds
  const s3Ok = validateStartupEnvironment(
    {
      ...baseProdEnv,
      DOCUMENT_STORAGE_MODE: 's3',
      S3_BUCKET: 'fahamni-documents-prod',
      S3_REGION: 'eu-west-1',
      S3_ENDPOINT: 'https://s3.example.com',
      S3_ACCESS_KEY_ID: 'AKIA_TEST',
      S3_SECRET_ACCESS_KEY: 'secret_test',
      DEPLOYMENT_REPLICAS: '3',
    },
    { requireDistIndex: false }
  );
  assert.equal(s3Ok.documentStorageMode, 's3');
  assert.equal(s3Ok.s3Bucket, 'fahamni-documents-prod');
  assert.equal(s3Ok.s3Region, 'eu-west-1');
  assert.equal(s3Ok.s3Endpoint, 'https://s3.example.com');
  assert.equal(s3Ok.s3ForcePathStyle, false);

  // s3 with force path style
  const s3PathStyle = validateStartupEnvironment(
    {
      ...baseProdEnv,
      DOCUMENT_STORAGE_MODE: 's3',
      S3_BUCKET: 'fahamni-bucket',
      S3_FORCE_PATH_STYLE: 'true',
      DEPLOYMENT_REPLICAS: '1',
    },
    { requireDistIndex: false }
  );
  assert.equal(s3PathStyle.s3ForcePathStyle, true);

  return 'EnvConfig s3 mode validation verified';
}

/* ------------------------------------------------------------------ */
/* CreateAndVerify adapter test                                       */
/* ------------------------------------------------------------------ */

async function testCreateAndVerifyAdapter() {
  const root = makeTempStorageRoot();
  process.env.DOCUMENT_STORAGE_ROOT = root;
  try {
    const { adapter, health } = await createAndVerifyDocumentStorageAdapter(
      'single_replica_local',
      { localRoot: root }
    );
    assert.equal(health.writable, true);
    assert.equal(health.mode, 'single_replica_local');
    assert.equal(adapter.mode, 'single_replica_local');

    // Put a file through the verified adapter
    const buffer = makeValidPdfBuffer('CreateAndVerify Test');
    const storageKey = `${crypto.randomUUID()}.pdf`;
    const result = await adapter.put({ storageKey, buffer });
    assert.equal(result.sizeBytes, buffer.length);

    return 'CreateAndVerify adapter works';
  } finally {
    delete process.env.DOCUMENT_STORAGE_ROOT;
    fs.rmSync(root, { recursive: true, force: true });
    trackedTempDirs.delete(root);
  }
}

/* ------------------------------------------------------------------ */
/* Stream SHA-256 tamper detection (local adapter)                   */
/* ------------------------------------------------------------------ */

async function testLocalAdapterStreamTamperDetection() {
  const root = makeTempStorageRoot();
  process.env.DOCUMENT_STORAGE_ROOT = root;
  try {
    const adapter = createDocumentStorageAdapter('single_replica_local', { localRoot: root });

    const buffer = makeValidPdfBuffer('Tamper Detection Test');
    const storageKey = `${crypto.randomUUID()}.pdf`;
    await adapter.put({ storageKey, buffer });

    // Tamper with the file on disk
    const filePath = path.join(root, storageKey);
    const tampered = Buffer.from(buffer);
    tampered[50] = tampered[50] === 0x41 ? 0x42 : 0x41;
    fs.writeFileSync(filePath, tampered);

    // getStream with expectedSha256 should reject
    await assert.rejects(
      adapter.getStream({
        storageKey,
        expectedSha256: crypto.createHash('sha256').update(buffer).digest('hex'),
        expectedSizeBytes: buffer.length,
      }),
      (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_CHECKSUM_MISMATCH'
    );

    // get with expectedSha256 should also reject
    await assert.rejects(
      adapter.get({
        storageKey,
        expectedSha256: crypto.createHash('sha256').update(buffer).digest('hex'),
        expectedSizeBytes: buffer.length,
      }),
      (err: unknown) => err instanceof DocumentStorageError && err.code === 'DOCUMENT_CHECKSUM_MISMATCH'
    );

    return 'Stream tamper detection verified';
  } finally {
    delete process.env.DOCUMENT_STORAGE_ROOT;
    fs.rmSync(root, { recursive: true, force: true });
    trackedTempDirs.delete(root);
  }
}

/* ------------------------------------------------------------------ */
/* Main                                                               */
/* ------------------------------------------------------------------ */

async function main() {
  const results: { name: string; passed: boolean; details: string }[] = [];

  async function runTest(name: string, fn: () => Promise<string>) {
    try {
      const details = await fn();
      results.push({ name, passed: true, details });
      console.log(`PASS: ${name} — ${details}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({ name, passed: false, details: msg });
      console.error(`FAIL: ${name} — ${msg}`);
    }
  }

  await initializeQaEnvironmentAndPreflight();
  await setupIsolatedQaDatabase();

  await runTest('Local adapter put/get/delete/stream/exists/list', testLocalAdapterPutGetDelete);
  await runTest('Local adapter rejects invalid storage keys', testLocalAdapterInvalidStorageKey);
  await runTest('Local adapter get missing file returns 404', testLocalAdapterGetMissing);
  await runTest('Local adapter verifyWritable fails on missing dir', testLocalAdapterVerifyWritableFailsOnMissingDir);
  await runTest('Factory defaults to single_replica_local', testFactoryDefaultMode);
  await runTest('Factory respects shared_posix mode from env', testFactorySharedPosixMode);
  await runTest('S3 mode without bucket throws', testFactoryS3ModeMissingBucket);
  await runTest('EnvConfig s3 mode validation', testEnvConfigS3ModeValidation);
  await runTest('CreateAndVerify adapter works', testCreateAndVerifyAdapter);
  await runTest('Local adapter stream tamper detection', testLocalAdapterStreamTamperDetection);

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;

  console.log(`\n=== [STORAGE ABSTRACTION] ${passed}/${results.length} tests passed ===`);

  await cleanupTempDirs();

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('TEST SUITE FAILED:', err);
  process.exit(1);
});
