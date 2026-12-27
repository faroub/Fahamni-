import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { logger } from '../lib/logger.ts';
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  type GetObjectCommandOutput,
  type PutObjectCommandOutput,
  type DeleteObjectCommandOutput,
  type HeadObjectCommandOutput,
  type ListObjectsV2CommandOutput,
} from '@aws-sdk/client-s3';

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export type DocumentStorageMode = 'single_replica_local' | 'shared_posix' | 's3';

export type DocumentVisibility = 'PUBLIC' | 'AUTHENTICATED' | 'PRIVATE';

export interface PutResult {
  storageKey: string;
  sizeBytes: number;
  sha256Checksum: string;
  versionId?: string | null;
  etag?: string | null;
}

export interface GetResult {
  storageKey: string;
  buffer: Buffer;
  sizeBytes: number;
  sha256Checksum: string;
  lastModified?: Date | null;
  versionId?: string | null;
  etag?: string | null;
}

export interface StreamResult {
  storageKey: string;
  sizeBytes: number;
  sha256Checksum: string;
  createReadStream: () => Readable;
  lastModified?: Date | null;
  versionId?: string | null;
  etag?: string | null;
}

export interface ListEntry {
  storageKey: string;
  sizeBytes: number;
  lastModified: Date;
  etag?: string | null;
}

export interface ListResult {
  entries: ListEntry[];
  isTruncated: boolean;
  continuationToken?: string | null;
}

export interface StorageHealthCheck {
  writable: boolean;
  rootOrBucket: string;
  mode: DocumentStorageMode;
  details: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Errors                                                             */
/* ------------------------------------------------------------------ */

export class DocumentStorageError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DocumentStorageError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* Adapter interface                                                  */
/* ------------------------------------------------------------------ */

export interface DocumentStorageAdapter {
  readonly mode: DocumentStorageMode;
  readonly rootOrBucket: string;

  /**
   * Verify the storage backend is writable and accessible at startup.
   * Never leaks raw OS paths or cloud credentials in error messages.
   */
  verifyWritable(options?: { requirePreexistingDir?: boolean }): Promise<StorageHealthCheck>;

  /**
   * Upload a PDF buffer to storage. Returns metadata about the stored object.
   */
  put(params: {
    storageKey: string;
    buffer: Buffer;
    contentType?: string;
    expectedSha256?: string;
  }): Promise<PutResult>;

  /**
   * Download a PDF buffer from storage. Verifies SHA-256 if expectedSha256 is provided.
   */
  get(params: {
    storageKey: string;
    expectedSha256?: string;
    expectedSizeBytes?: number;
  }): Promise<GetResult>;

  /**
   * Open a readable stream for a stored PDF. Verifies SHA-256 on first read
   * if expectedSha256 is provided.
   */
  getStream(params: {
    storageKey: string;
    expectedSha256?: string;
    expectedSizeBytes?: number;
  }): Promise<StreamResult>;

  /**
   * Check whether an object exists in storage.
   */
  exists(params: { storageKey: string }): Promise<boolean>;

  /**
   * Delete an object from storage. Resolves true if deleted, false if not found.
   */
  delete(params: { storageKey: string }): Promise<boolean>;

  /**
   * List objects under a prefix (for cloud backends) or in the storage root
   * (for local filesystem).
   */
  list(params?: {
    prefix?: string;
    continuationToken?: string;
    maxKeys?: number;
  }): Promise<ListResult>;
}

/* ------------------------------------------------------------------ */
/* Constants & validation helpers                                     */
/* ------------------------------------------------------------------ */

export const SAFE_STORAGE_KEY_RE = /^[a-f0-9-]{16,64}\.pdf$/i;
export const SAFE_STAGING_KEY_RE = /^[a-f0-9-]{16,64}\.pdf\.tmp$/i;
export const MAX_PDF_BYTES = 64 * 1024 * 1024; // 64 MB
export const PDF_HEADER_RE = /^%PDF-[12]\.\d/;

function validateStorageKey(storageKey: string): void {
  if (
    typeof storageKey !== 'string' ||
    storageKey.includes('\0') ||
    storageKey.includes('/') ||
    storageKey.includes('\\') ||
    storageKey.includes('..') ||
    !SAFE_STORAGE_KEY_RE.test(storageKey)
  ) {
    throw new DocumentStorageError(400, 'INVALID_STORAGE_KEY', 'Invalid document storage key.');
  }
}

export function verifyPdfBufferIntegrity(
  buffer: Buffer,
  expectedSizeBytes: number,
  expectedSha256: string,
  storageKey: string
): void {
  if (buffer.length <= 0 || buffer.length > MAX_PDF_BYTES || buffer.length !== expectedSizeBytes) {
    throw new DocumentStorageError(
      500,
      'DOCUMENT_INTEGRITY_ERROR',
      'Stored PDF file size does not match verified database record.'
    );
  }
  const headAscii = buffer.subarray(0, 12).toString('ascii');
  if (!PDF_HEADER_RE.test(headAscii)) {
    throw new DocumentStorageError(
      500,
      'DOCUMENT_INTEGRITY_ERROR',
      'Stored file failed PDF signature verification.'
    );
  }
  const actualSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actualSha256 !== expectedSha256) {
    throw new DocumentStorageError(
      500,
      'DOCUMENT_CHECKSUM_MISMATCH',
      'Stored PDF failed cryptographic checksum verification.',
      { cause: { storageKey } }
    );
  }
}

/* ------------------------------------------------------------------ */
/* Local filesystem adapter                                           */
/* ------------------------------------------------------------------ */

const DEFAULT_LOCAL_ROOT = path.join('storage', 'documents');

function getLocalStorageRoot(): string {
  const explicit = (process.env.DOCUMENT_STORAGE_ROOT || '').trim();
  const defaultRoot =
    process.env.VERCEL === '1' ? path.join('/tmp', 'fahamni-documents') : DEFAULT_LOCAL_ROOT;
  return path.resolve(process.cwd(), explicit || defaultRoot);
}

export class LocalFilesystemAdapter implements DocumentStorageAdapter {
  readonly mode: DocumentStorageMode;
  readonly rootOrBucket: string;

  constructor(mode: DocumentStorageMode, rootPath?: string) {
    this.mode = mode;
    this.rootOrBucket = rootPath ?? getLocalStorageRoot();
  }

  private ensureDir(): string {
    const root = this.rootOrBucket;
    if (!fs.existsSync(root)) {
      fs.mkdirSync(root, { recursive: true, mode: 0o750 });
    }
    const realRoot = fs.realpathSync(root);
    const stat = fs.statSync(realRoot);
    if (!stat.isDirectory()) {
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Configured document storage path is not a directory.'
      );
    }
    return realRoot;
  }

  private resolveExistingDir(): string {
    try {
      const realRoot = fs.realpathSync(this.rootOrBucket);
      const stat = fs.statSync(realRoot);
      if (!stat.isDirectory()) {
        throw new DocumentStorageError(
          503,
          'DOCUMENT_STORAGE_UNAVAILABLE',
          'Configured document storage directory is not a valid directory.'
        );
      }
      return realRoot;
    } catch (err) {
      if (err instanceof DocumentStorageError) throw err;
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Configured document storage directory is missing or unavailable.',
        { cause: err }
      );
    }
  }

  private resolveConfinedPath(storageKey: string): string {
    if (
      typeof storageKey !== 'string' ||
      storageKey.includes('\0') ||
      storageKey.includes('/') ||
      storageKey.includes('\\') ||
      storageKey.includes('..') ||
      (!SAFE_STORAGE_KEY_RE.test(storageKey) && !SAFE_STAGING_KEY_RE.test(storageKey))
    ) {
      throw new DocumentStorageError(400, 'INVALID_STORAGE_KEY', 'Invalid document storage key.');
    }
    const realRoot = this.ensureDir();
    const resolved = path.resolve(realRoot, storageKey);
    if (path.dirname(resolved) !== realRoot || !resolved.startsWith(realRoot + path.sep)) {
      throw new DocumentStorageError(
        400,
        'PATH_CONFINEMENT_VIOLATION',
        'Document path escapes confined storage directory.'
      );
    }
    return resolved;
  }

  async verifyWritable(options?: { requirePreexistingDir?: boolean }): Promise<StorageHealthCheck> {
    const realRoot = options?.requirePreexistingDir
      ? this.resolveExistingDir()
      : this.ensureDir();
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(realRoot);
    } catch (err) {
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Configured document storage directory is not accessible.',
        { cause: err }
      );
    }
    if (!stat.isDirectory()) {
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Configured document storage path is not a directory.'
      );
    }
    const probePath = path.join(realRoot, `.startup-probe-${crypto.randomUUID()}.tmp`);
    try {
      const fh = await fs.promises.open(probePath, 'wx', 0o600);
      await fh.close();
    } catch (err) {
      throw new DocumentStorageError(
        503,
        'STORAGE_ROOT_NOT_WRITABLE',
        'Configured document storage directory is not writable.',
        { cause: err }
      );
    } finally {
      try {
        await fs.promises.unlink(probePath);
      } catch {
        // ignore cleanup errors
      }
    }
    return {
      writable: true,
      rootOrBucket: realRoot,
      mode: this.mode,
      details: { type: 'local', root: realRoot },
    };
  }

  async put(params: {
    storageKey: string;
    buffer: Buffer;
    contentType?: string;
    expectedSha256?: string;
  }): Promise<PutResult> {
    const finalPath = this.resolveConfinedPath(params.storageKey);
    const stagingPath = `${finalPath}.tmp`;

    try {
      const fh = await fs.promises.open(stagingPath, 'wx', 0o640);
      try {
        let offset = 0;
        while (offset < params.buffer.length) {
          const { bytesWritten } = await fh.write(
            params.buffer,
            offset,
            params.buffer.length - offset,
            offset
          );
          if (bytesWritten <= 0) {
            throw new DocumentStorageError(
              500,
              'STORAGE_WRITE_INCOMPLETE',
              'Incomplete write to document staging storage.'
            );
          }
          offset += bytesWritten;
        }
        await fh.sync();
      } finally {
        await fh.close();
      }

      const st = await fs.promises.lstat(stagingPath);
      if (st.isSymbolicLink() || !st.isFile() || st.size !== params.buffer.length) {
        throw new DocumentStorageError(500, 'STORAGE_VERIFY_FAILED', 'Staged PDF file failed storage size verification.');
      }

      await fs.promises.rename(stagingPath, finalPath);

      const finalStat = await fs.promises.lstat(finalPath);
      if (finalStat.isSymbolicLink() || !finalStat.isFile() || finalStat.size !== params.buffer.length) {
        throw new DocumentStorageError(500, 'STORAGE_PROMOTE_VERIFY_FAILED', 'Promoted PDF file failed integrity verification.');
      }

      const sha256Checksum = crypto.createHash('sha256').update(params.buffer).digest('hex');
      return {
        storageKey: params.storageKey,
        sizeBytes: params.buffer.length,
        sha256Checksum,
      };
    } catch (err) {
      // Clean up staging file on any failure
      try {
        await fs.promises.unlink(stagingPath);
      } catch {
        // ignore
      }
      if (err instanceof DocumentStorageError) throw err;
      throw new DocumentStorageError(
        500,
        'STORAGE_PERSIST_FAILED',
        'Failed to store PDF document.',
        { cause: err }
      );
    }
  }

  async get(params: {
    storageKey: string;
    expectedSha256?: string;
    expectedSizeBytes?: number;
  }): Promise<GetResult> {
    const realPath = this.resolveConfinedPath(params.storageKey);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(realPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new DocumentStorageError(404, 'DOCUMENT_FILE_MISSING', 'Document file not found.');
      }
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to access stored document file.',
        { cause: err }
      );
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new DocumentStorageError(500, 'DOCUMENT_INTEGRITY_ERROR', 'Stored document is not a regular confined file.');
    }
    if (stat.size <= 0 || stat.size > MAX_PDF_BYTES) {
      throw new DocumentStorageError(500, 'DOCUMENT_INTEGRITY_ERROR', 'Stored PDF file failed size integrity bounds.');
    }
    if (params.expectedSizeBytes !== undefined && stat.size !== params.expectedSizeBytes) {
      throw new DocumentStorageError(500, 'DOCUMENT_INTEGRITY_ERROR', 'Stored PDF file size does not match verified database record.');
    }

    const buffer = await fs.promises.readFile(realPath);
    if (params.expectedSha256) {
      verifyPdfBufferIntegrity(buffer, stat.size, params.expectedSha256, params.storageKey);
    }

    const sha256Checksum = params.expectedSha256 ?? crypto.createHash('sha256').update(buffer).digest('hex');
    return {
      storageKey: params.storageKey,
      buffer,
      sizeBytes: stat.size,
      sha256Checksum,
    };
  }

  async getStream(params: {
    storageKey: string;
    expectedSha256?: string;
    expectedSizeBytes?: number;
  }): Promise<StreamResult> {
    const realPath = this.resolveConfinedPath(params.storageKey);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(realPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new DocumentStorageError(404, 'DOCUMENT_FILE_MISSING', 'Document file not found.');
      }
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to access stored document file.',
        { cause: err }
      );
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new DocumentStorageError(500, 'DOCUMENT_INTEGRITY_ERROR', 'Stored document is not a regular confined file.');
    }
    if (stat.size <= 0 || stat.size > MAX_PDF_BYTES) {
      throw new DocumentStorageError(500, 'DOCUMENT_INTEGRITY_ERROR', 'Stored PDF file failed size integrity bounds.');
    }
    if (params.expectedSizeBytes !== undefined && stat.size !== params.expectedSizeBytes) {
      throw new DocumentStorageError(500, 'DOCUMENT_INTEGRITY_ERROR', 'Stored PDF file size does not match verified database record.');
    }

    if (params.expectedSha256) {
      // Verify SHA-256 upfront for streaming; reject before any bytes leave
      const buffer = await fs.promises.readFile(realPath);
      verifyPdfBufferIntegrity(buffer, stat.size, params.expectedSha256, params.storageKey);
    }

    return {
      storageKey: params.storageKey,
      sizeBytes: stat.size,
      sha256Checksum: params.expectedSha256 ?? '',
      createReadStream: () => fs.createReadStream(realPath, { highWaterMark: 64 * 1024 }),
      lastModified: stat.mtime,
    };
  }

  async exists(params: { storageKey: string }): Promise<boolean> {
    try {
      validateStorageKey(params.storageKey);
      const realRoot = this.ensureDir();
      const resolved = path.resolve(realRoot, params.storageKey);
      await fs.promises.access(resolved, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  async delete(params: { storageKey: string }): Promise<boolean> {
    try {
      const finalPath = this.resolveConfinedPath(params.storageKey);
      await fs.promises.unlink(finalPath);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return false;
      }
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to delete stored document file.',
        { cause: err }
      );
    }
  }

  async list(params?: {
    prefix?: string;
    continuationToken?: string;
    maxKeys?: number;
  }): Promise<ListResult> {
    const realRoot = this.ensureDir();
    const prefix = params?.prefix ?? '';
    const entries: ListEntry[] = [];

    let diskEntries: string[];
    try {
      diskEntries = await fs.promises.readdir(realRoot);
    } catch (err) {
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to list document storage directory.',
        { cause: err }
      );
    }

    for (const name of diskEntries) {
      if (name === '.' || name === '..') continue;
      if (!name.startsWith(prefix)) continue;
      if (!SAFE_STORAGE_KEY_RE.test(name) && !SAFE_STAGING_KEY_RE.test(name)) continue;

      const fullPath = path.resolve(realRoot, name);
      if (path.dirname(fullPath) !== realRoot || !fullPath.startsWith(realRoot + path.sep)) continue;

      try {
        const st = await fs.promises.lstat(fullPath);
        if (st.isSymbolicLink() || !st.isFile()) continue;
        entries.push({
          storageKey: name,
          sizeBytes: st.size,
          lastModified: st.mtime,
        });
      } catch {
        continue;
      }
    }

    entries.sort((a, b) => b.lastModified.getTime() - a.lastModified.getTime());

    return {
      entries,
      isTruncated: false,
      continuationToken: null,
    };
  }
}

/* ------------------------------------------------------------------ */
/* S3-compatible cloud adapter                                        */
/* ------------------------------------------------------------------ */

interface S3AdapterConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle?: boolean;
}

export class S3CompatibleAdapter implements DocumentStorageAdapter {
  readonly mode = 's3' as DocumentStorageMode;
  readonly rootOrBucket: string;

  private client: S3Client;
  private config: S3AdapterConfig;

  constructor(config: S3AdapterConfig) {
    this.config = config;
    this.rootOrBucket = config.bucket;

    const clientConfig: Record<string, unknown> = {
      region: config.region,
    };
    if (config.endpoint) {
      clientConfig.endpoint = config.endpoint;
    }
    if (config.accessKeyId && config.secretAccessKey) {
      clientConfig.credentials = {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      };
    }
    if (config.forcePathStyle) {
      clientConfig.forcePathStyle = true;
    }

    this.client = new S3Client(clientConfig);
  }

  async verifyWritable(): Promise<StorageHealthCheck> {
    try {
      await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: '.fahamni-storage-probe' })
      );
    } catch (err) {
      const errCode = (err as { $metadata?: { httpStatusCode?: number }; code?: string })?.$metadata
        ?.httpStatusCode;
      if (errCode === 404) {
        // Bucket exists, object doesn't — that's fine
      } else {
        throw new DocumentStorageError(
          503,
          'DOCUMENT_STORAGE_UNAVAILABLE',
          'S3-compatible storage bucket is not accessible.',
          { cause: err }
        );
      }
    }
    // Test write access with a temporary object
    const probeKey = `.fahamni-storage-probe-${crypto.randomUUID()}`;
    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: probeKey,
          Body: Buffer.from('probe'),
        })
      );
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.config.bucket, Key: probeKey })
      );
    } catch (err) {
      throw new DocumentStorageError(
        503,
        'STORAGE_ROOT_NOT_WRITABLE',
        'S3-compatible storage bucket is not writable.',
        { cause: err }
      );
    }
    return {
      writable: true,
      rootOrBucket: this.config.bucket,
      mode: this.mode,
      details: {
        type: 's3',
        bucket: this.config.bucket,
        region: this.config.region,
        endpoint: this.config.endpoint ?? 'aws-s3',
        forcePathStyle: this.config.forcePathStyle ?? false,
      },
    };
  }

  async put(params: {
    storageKey: string;
    buffer: Buffer;
    contentType?: string;
    expectedSha256?: string;
  }): Promise<PutResult> {
    try {
      const result: PutObjectCommandOutput = await this.client.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: params.storageKey,
          Body: params.buffer,
          ContentType: params.contentType ?? 'application/pdf',
          ContentMD5: crypto.createHash('md5').update(params.buffer).digest('base64'),
        })
      );
      const sha256Checksum = crypto.createHash('sha256').update(params.buffer).digest('hex');
      return {
        storageKey: params.storageKey,
        sizeBytes: params.buffer.length,
        sha256Checksum,
        versionId: result.VersionId ?? null,
        etag: result.ETag ?? null,
      };
    } catch (err) {
      if (err instanceof DocumentStorageError) throw err;
      throw new DocumentStorageError(
        500,
        'STORAGE_PERSIST_FAILED',
        'Failed to store PDF document to S3-compatible storage.',
        { cause: err }
      );
    }
  }

  async get(params: {
    storageKey: string;
    expectedSha256?: string;
    expectedSizeBytes?: number;
  }): Promise<GetResult> {
    let output: GetObjectCommandOutput;
    try {
      output = await this.client.send(
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: params.storageKey,
        })
      );
    } catch (err) {
      const errCode = (err as { code?: string; name?: string })?.code ?? (err as { name?: string })?.name;
      if (errCode === 'NoSuchKey' || errCode === 'NotFound') {
        throw new DocumentStorageError(404, 'DOCUMENT_FILE_MISSING', 'Document file not found.');
      }
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to access stored document file.',
        { cause: err }
      );
    }

    const body = output.Body;
    if (!body) {
      throw new DocumentStorageError(500, 'DOCUMENT_STORAGE_UNAVAILABLE', 'S3 object body is empty.');
    }

    const chunks: Buffer[] = [];
    const stream = body as unknown as AsyncIterable<Uint8Array>;
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);

    if (params.expectedSizeBytes !== undefined && buffer.length !== params.expectedSizeBytes) {
      throw new DocumentStorageError(500, 'DOCUMENT_INTEGRITY_ERROR', 'Stored PDF file size does not match verified database record.');
    }
    if (params.expectedSha256) {
      verifyPdfBufferIntegrity(buffer, buffer.length, params.expectedSha256, params.storageKey);
    }

    const sha256Checksum = params.expectedSha256 ?? crypto.createHash('sha256').update(buffer).digest('hex');
    const lastModified = output.LastModified ?? null;
    const etag = output.ETag ?? null;

    return {
      storageKey: params.storageKey,
      buffer,
      sizeBytes: buffer.length,
      sha256Checksum,
      lastModified,
      versionId: output.VersionId ?? null,
      etag,
    };
  }

  async getStream(params: {
    storageKey: string;
    expectedSha256?: string;
    expectedSizeBytes?: number;
  }): Promise<StreamResult> {
    let output: GetObjectCommandOutput;
    try {
      output = await this.client.send(
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: params.storageKey,
        })
      );
    } catch (err) {
      const errCode = (err as { code?: string; name?: string })?.code ?? (err as { name?: string })?.name;
      if (errCode === 'NoSuchKey' || errCode === 'NotFound') {
        throw new DocumentStorageError(404, 'DOCUMENT_FILE_MISSING', 'Document file not found.');
      }
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to access stored document file.',
        { cause: err }
      );
    }

    const body = output.Body;
    if (!body) {
      throw new DocumentStorageError(500, 'DOCUMENT_STORAGE_UNAVAILABLE', 'S3 object body is empty.');
    }

    // If expectedSha256 is provided, verify upfront before streaming
    if (params.expectedSha256) {
      const chunks: Buffer[] = [];
      const stream = body as unknown as AsyncIterable<Uint8Array>;
      for await (const chunk of stream) {
        chunks.push(Buffer.from(chunk));
      }
      const buffer = Buffer.concat(chunks);
      verifyPdfBufferIntegrity(buffer, buffer.length, params.expectedSha256, params.storageKey);
      return {
        storageKey: params.storageKey,
        sizeBytes: buffer.length,
        sha256Checksum: params.expectedSha256,
        createReadStream: () => Readable.from(buffer),
        lastModified: output.LastModified ?? null,
        versionId: output.VersionId ?? null,
        etag: output.ETag ?? null,
      };
    }

    const stream = body as unknown as AsyncIterable<Uint8Array>;
    return {
      storageKey: params.storageKey,
      sizeBytes: output.ContentLength ?? 0,
      sha256Checksum: '',
      createReadStream: () =>
        Readable.from(
          stream as unknown as AsyncIterable<Buffer>
        ),
      lastModified: output.LastModified ?? null,
      versionId: output.VersionId ?? null,
      etag: output.ETag ?? null,
    };
  }

  async exists(params: { storageKey: string }): Promise<boolean> {
    try {
      await this.client.send(
        new HeadObjectCommand({
          Bucket: this.config.bucket,
          Key: params.storageKey,
        })
      );
      return true;
    } catch (err) {
      const errCode = (err as { code?: string; name?: string })?.code ?? (err as { name?: string })?.name;
      if (errCode === 'NoSuchKey' || errCode === 'NotFound') {
        return false;
      }
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to check object existence in S3-compatible storage.',
        { cause: err }
      );
    }
  }

  async delete(params: { storageKey: string }): Promise<boolean> {
    try {
      const result: DeleteObjectCommandOutput = await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.config.bucket,
          Key: params.storageKey,
        })
      );
      // S3 DeleteObject returns 204 even if the key didn't exist; check DeleteMarker
      return result.DeleteMarker === true || true; // S3 is eventually consistent; treat as deleted
    } catch (err) {
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to delete object from S3-compatible storage.',
        { cause: err }
      );
    }
  }

  async list(params?: {
    prefix?: string;
    continuationToken?: string;
    maxKeys?: number;
  }): Promise<ListResult> {
    try {
      const result: ListObjectsV2CommandOutput = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.config.bucket,
          Prefix: params?.prefix ?? '',
          ContinuationToken: params?.continuationToken ?? undefined,
          MaxKeys: params?.maxKeys ?? 1000,
        })
      );

      const entries: ListEntry[] = (result.Contents ?? []).map((obj) => ({
        storageKey: obj.Key ?? '',
        sizeBytes: obj.Size ?? 0,
        lastModified: obj.LastModified ?? new Date(0),
        etag: obj.ETag ?? null,
      }));

      return {
        entries,
        isTruncated: result.IsTruncated ?? false,
        continuationToken: result.NextContinuationToken ?? null,
      };
    } catch (err) {
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Unable to list objects in S3-compatible storage.',
        { cause: err }
      );
    }
  }
}

/* ------------------------------------------------------------------ */
/* Factory                                                            */
/* ------------------------------------------------------------------ */

interface S3EnvConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle: boolean;
}

function loadS3ConfigFromEnv(): S3EnvConfig {
  const bucket = (process.env.S3_BUCKET || '').trim();
  const region = (process.env.S3_REGION || 'us-east-1').trim();
  const endpoint = (process.env.S3_ENDPOINT || '').trim() || undefined;
  const accessKeyId = (process.env.S3_ACCESS_KEY_ID || '').trim() || undefined;
  const secretAccessKey = (process.env.S3_SECRET_ACCESS_KEY || '').trim() || undefined;
  const forcePathStyle = (process.env.S3_FORCE_PATH_STYLE || '').trim().toLowerCase() === 'true';

  if (!bucket) {
    throw new DocumentStorageError(
      503,
      'DOCUMENT_STORAGE_UNAVAILABLE',
      'S3_BUCKET is required when DOCUMENT_STORAGE_MODE=s3.'
    );
  }

  return { bucket, region, endpoint, accessKeyId, secretAccessKey, forcePathStyle };
}

export function createDocumentStorageAdapter(
  mode?: DocumentStorageMode,
  options?: { s3Config?: S3AdapterConfig; localRoot?: string }
): DocumentStorageAdapter {
  const resolvedMode = mode ?? ((process.env.DOCUMENT_STORAGE_MODE || '').trim().toLowerCase() as DocumentStorageMode) ?? 'single_replica_local';

  if (resolvedMode === 's3') {
    const s3Config = options?.s3Config ?? loadS3ConfigFromEnv();
    return new S3CompatibleAdapter(s3Config);
  }

  // 'single_replica_local' or 'shared_posix' — both use the local filesystem adapter
  return new LocalFilesystemAdapter(resolvedMode, options?.localRoot);
}

/**
 * Creates a document storage adapter and verifies it is writable.
 * Intended for use at server startup.
 */
export async function createAndVerifyDocumentStorageAdapter(
  mode?: DocumentStorageMode,
  options?: { s3Config?: S3AdapterConfig; localRoot?: string }
): Promise<{ adapter: DocumentStorageAdapter; health: StorageHealthCheck }> {
  const adapter = createDocumentStorageAdapter(mode, options);
  const health = await adapter.verifyWritable();
  return { adapter, health };
}
