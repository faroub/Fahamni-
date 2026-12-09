import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const CONFIGURED_STORAGE_ROOT = path.resolve(
  process.cwd(),
  process.env.DOCUMENT_STORAGE_ROOT || path.join('storage', 'documents')
);
export const MAX_PDF_BYTES = 64 * 1024 * 1024; // 64 MB
export const MAX_PDF_BASE64_CHARS = Math.ceil((MAX_PDF_BYTES * 4) / 3) + 128;

export const SAFE_STORAGE_KEY_RE = /^[a-f0-9-]{16,64}\.pdf$/i;
export const SAFE_STAGING_KEY_RE = /^[a-f0-9-]{16,64}\.pdf\.tmp$/i;
export const PDF_HEADER_RE = /^%PDF-[12]\.\d/;
export const PDF_OBJECT_RE = /\b\d+\s+\d+\s+obj\b/;
export const PDF_ENDOBJ_RE = /\bendobj\b/;
export const PDF_STRUCTURE_RE = /(\/(Catalog|Root|Pages|ObjStm)\b|\bxref\b)/;
export const PDF_EOF_TAIL_RE = /%%EOF[\r\n\s]*$/;
export const PDF_ACTIVE_CONTENT_RE =
  /\/(JavaScript|JS|Launch|RichMedia|XFA|EmbeddedFiles|OpenAction|AA|GoToR|GoToE|SubmitForm|ImportData|Sound|Movie)\b/i;

export type PdfLinkTarget = 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION' | 'AI_SOLUTION';
export type DocumentVisibility = 'PUBLIC' | 'AUTHENTICATED' | 'PRIVATE';
export type PdfCacheMode = 'no-store' | 'public-revalidate';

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

export const inFlightStorageKeys = new Set<string>();

export function trackInFlightUploadKeys(storageKey: string): () => void {
  const stagingKey = `${storageKey}.tmp`;
  inFlightStorageKeys.add(storageKey);
  inFlightStorageKeys.add(stagingKey);
  return () => {
    inFlightStorageKeys.delete(storageKey);
    inFlightStorageKeys.delete(stagingKey);
  };
}

export function ensureStorageDir(rootPath: string = CONFIGURED_STORAGE_ROOT): string {
  try {
    if (!fs.existsSync(rootPath)) {
      fs.mkdirSync(rootPath, { recursive: true, mode: 0o750 });
    }
    const realRoot = fs.realpathSync(rootPath);
    const stat = fs.statSync(realRoot);
    if (!stat.isDirectory()) {
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Configured document storage path is not a directory.'
      );
    }
    return realRoot;
  } catch (err) {
    if (err instanceof DocumentStorageError) throw err;
    throw new DocumentStorageError(
      503,
      'DOCUMENT_STORAGE_UNAVAILABLE',
      'Document storage directory is unavailable.',
      { cause: err }
    );
  }
}

export function resolveExistingStorageDir(rootPath: string = CONFIGURED_STORAGE_ROOT): string {
  try {
    const realRoot = fs.realpathSync(rootPath);
    const stat = fs.statSync(realRoot);
    if (!stat.isDirectory()) {
      throw new DocumentStorageError(
        503,
        'DOCUMENT_STORAGE_UNAVAILABLE',
        'Document storage directory is not a valid directory.'
      );
    }
    return realRoot;
  } catch (err) {
    if (err instanceof DocumentStorageError) throw err;
    throw new DocumentStorageError(
      503,
      'DOCUMENT_STORAGE_UNAVAILABLE',
      'Document storage directory is missing or unavailable.',
      { cause: err }
    );
  }
}

export function getDocumentStorageRoot(): string {
  return ensureStorageDir();
}

import { logger } from '../lib/logger.ts';

export async function safeUnlinkFile(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logger.error('document_storage_error', { operation: 'safeUnlinkFile', error: err });
    }
  }
}

export async function verifyDocumentStorageWritable(
  options?: { storageRootOverride?: string; requirePreexistingDir?: boolean }
): Promise<{ rootPath: string }> {
  const targetRoot = options?.storageRootOverride ?? CONFIGURED_STORAGE_ROOT;
  const realRoot = options?.requirePreexistingDir
    ? resolveExistingStorageDir(targetRoot)
    : ensureStorageDir(targetRoot);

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
    await safeUnlinkFile(probePath);
  }
  return { rootPath: realRoot };
}

export function resolveConfinedPath(storageKey: string): string {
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
  const realRoot = ensureStorageDir();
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

export function resolveConfinedStagingPath(stagingKey: string): string {
  if (
    typeof stagingKey !== 'string' ||
    stagingKey.includes('\0') ||
    stagingKey.includes('/') ||
    stagingKey.includes('\\') ||
    stagingKey.includes('..') ||
    !SAFE_STAGING_KEY_RE.test(stagingKey)
  ) {
    throw new DocumentStorageError(400, 'INVALID_STAGING_KEY', 'Invalid document staging key.');
  }
  const realRoot = ensureStorageDir();
  const resolved = path.resolve(realRoot, stagingKey);
  if (path.dirname(resolved) !== realRoot || !resolved.startsWith(realRoot + path.sep)) {
    throw new DocumentStorageError(
      400,
      'PATH_CONFINEMENT_VIOLATION',
      'Document staging path escapes confined storage directory.'
    );
  }
  return resolved;
}

export async function assertConfinedExistingFile(
  filePath: string,
  expectedSizeBytes?: number,
  rootPathOverride?: string
): Promise<{ realPath: string; sizeBytes: number }> {
  const realRoot = resolveExistingStorageDir(rootPathOverride);
  let lstat: fs.Stats;
  try {
    lstat = await fs.promises.lstat(filePath);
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

  if (lstat.isSymbolicLink() || !lstat.isFile()) {
    throw new DocumentStorageError(
      500,
      'DOCUMENT_INTEGRITY_ERROR',
      'Stored document is not a regular confined file.'
    );
  }

  const realPath = await fs.promises.realpath(filePath);
  if (path.dirname(realPath) !== realRoot || !realPath.startsWith(realRoot + path.sep)) {
    throw new DocumentStorageError(
      500,
      'PATH_CONFINEMENT_VIOLATION',
      'Stored document resolves outside the confined storage directory.'
    );
  }

  if (lstat.size <= 0 || lstat.size > MAX_PDF_BYTES) {
    throw new DocumentStorageError(
      500,
      'DOCUMENT_INTEGRITY_ERROR',
      'Stored PDF file failed size integrity bounds.'
    );
  }

  if (expectedSizeBytes !== undefined && lstat.size !== expectedSizeBytes) {
    throw new DocumentStorageError(
      500,
      'DOCUMENT_INTEGRITY_ERROR',
      'Stored PDF file size does not match verified database record.'
    );
  }

  const fh = await fs.promises.open(realPath, 'r');
  try {
    const headerBuf = Buffer.alloc(10);
    const { bytesRead } = await fh.read(headerBuf, 0, 10, 0);
    const headAscii = headerBuf.subarray(0, bytesRead).toString('ascii');
    if (bytesRead < 8 || !PDF_HEADER_RE.test(headAscii)) {
      throw new DocumentStorageError(
        500,
        'DOCUMENT_INTEGRITY_ERROR',
        'Stored file failed PDF signature verification.'
      );
    }
  } finally {
    await fh.close();
  }

  return { realPath, sizeBytes: lstat.size };
}

export async function computeFileSha256Streaming(realPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(realPath, { highWaterMark: 64 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}
