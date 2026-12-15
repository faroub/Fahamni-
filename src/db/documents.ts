import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import type { Response } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  branches,
  departments,
  documents,
  exams,
  examSolutions,
  faculties,
  profiles,
  subjects,
  universities,
} from './schema.ts';
import { HydratedUserAccount, recordAuditLog } from './users.ts';

const DEFAULT_STORAGE_ROOT =
  process.env.VERCEL === '1'
    ? path.join('/tmp', 'fahamni-documents')
    : path.resolve(process.cwd(), path.join('storage', 'documents'));

const CONFIGURED_STORAGE_ROOT = process.env.DOCUMENT_STORAGE_ROOT
  ? path.resolve(process.cwd(), process.env.DOCUMENT_STORAGE_ROOT)
  : DEFAULT_STORAGE_ROOT;
export const MAX_PDF_BYTES = 64 * 1024 * 1024; // 64 MB
export const MAX_PDF_BASE64_CHARS = Math.ceil((MAX_PDF_BYTES * 4) / 3) + 128;

const SAFE_STORAGE_KEY_RE = /^[a-f0-9-]{16,64}\.pdf$/i;
const SAFE_STAGING_KEY_RE = /^[a-f0-9-]{16,64}\.pdf\.tmp$/i;
const PDF_HEADER_RE = /^%PDF-[12]\.\d/;
const PDF_OBJECT_RE = /\b\d+\s+\d+\s+obj\b/;
const PDF_ENDOBJ_RE = /\bendobj\b/;
const PDF_STRUCTURE_RE = /(\/(Catalog|Root|Pages|ObjStm)\b|\bxref\b)/;
const PDF_EOF_TAIL_RE = /%%EOF[\r\n\s]*$/;
const PDF_ACTIVE_CONTENT_RE =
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

const inFlightStorageKeys = new Set<string>();

export const documentMetadataColumns = {
  id: documents.id,
  storageKey: documents.storageKey,
  originalFilename: documents.originalFilename,
  mimeType: documents.mimeType,
  sizeBytes: documents.sizeBytes,
  sha256Checksum: documents.sha256Checksum,
  uploadedByUid: documents.uploadedByUid,
  visibility: documents.visibility,
  idempotencyKey: documents.idempotencyKey,
  createdAt: documents.createdAt,
};

export type DocumentMetadataRecord = Omit<typeof documents.$inferSelect, 'pdfData'>;

function normalizePdfBytea(raw: unknown): Buffer | null {
  if (!raw) return null;
  if (Buffer.isBuffer(raw)) return raw.length > 0 ? raw : null;
  if (raw instanceof Uint8Array) return raw.byteLength > 0 ? Buffer.from(raw) : null;
  return null;
}

function verifyPdfBufferIntegrity(
  buffer: Buffer,
  expectedSizeBytes: number,
  expectedSha256: string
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
      'Stored PDF failed cryptographic checksum verification.'
    );
  }
}

async function bestEffortCachePdfToDisk(storageKey: string, buffer: Buffer): Promise<void> {
  try {
    ensureStorageDir();
    const targetPath = resolveConfinedPath(storageKey);
    if (fs.existsSync(targetPath)) return;
    const stagingPath = resolveConfinedStagingPath(`${storageKey}.tmp`);
    await fs.promises.writeFile(stagingPath, buffer, { mode: 0o640, flag: 'wx' });
    await fs.promises.rename(stagingPath, targetPath);
  } catch {
    // Non-fatal: serverless/concurrent read-through falls back to streaming directly from Neon bytea
  }
}

function trackInFlightUploadKeys(storageKey: string): () => void {
  const stagingKey = `${storageKey}.tmp`;
  inFlightStorageKeys.add(storageKey);
  inFlightStorageKeys.add(stagingKey);
  return () => {
    inFlightStorageKeys.delete(storageKey);
    inFlightStorageKeys.delete(stagingKey);
  };
}

function ensureStorageDir(rootPath: string = CONFIGURED_STORAGE_ROOT): string {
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

function resolveExistingStorageDir(rootPath: string = CONFIGURED_STORAGE_ROOT): string {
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

/**
 * Verifies at server startup that the configured document storage directory exists,
 * resolves to a valid writable directory, and supports atomic file create/unlink operations.
 * Never leaks raw OS filesystem paths in thrown error messages.
 */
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

function resolveConfinedStagingPath(stagingKey: string): string {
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

async function assertConfinedExistingFile(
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

async function computeFileSha256Streaming(realPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(realPath, { highWaterMark: 64 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function safeUnlinkFile(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logger.error('document_storage_error', { operation: 'remove_file', error: err });
    }
  }
}

export function sanitizePdfFilename(rawFilename: string): string {
  const normalizedSlashes = String(rawFilename || 'document.pdf').replace(/\\/g, '/');
  const base = path.posix.basename(normalizedSlashes).trim();
  const cleaned = base
    .replace(/[\x00-\x1F\x7F"'<>|/:;=?()*`]/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, '_')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/_+/g, '_')
    .slice(0, 110);

  let stem = cleaned
    .replace(/\.pdf$/i, '')
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '');

  if (!stem || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) {
    stem = stem ? `doc-${stem}` : 'fahamni-document';
  }

  return `${stem}.pdf`;
}

function encodeRfc5987ValueChars(input: string): string {
  return encodeURIComponent(input).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function buildSafeContentDisposition(
  disposition: 'inline' | 'attachment',
  rawFilename: string
): string {
  const safeName = sanitizePdfFilename(rawFilename).replace(/["\\;\r\n]/g, '_');
  const encoded = encodeRfc5987ValueChars(safeName);
  return `${disposition}; filename="${safeName}"; filename*=UTF-8''${encoded}`;
}

export function applyPdfSecurityHeaders(
  res: Response,
  options: {
    disposition: 'inline' | 'attachment';
    filename: string;
    contentLength: number;
    cacheMode: PdfCacheMode;
    pdfSource?: 'uploaded' | 'generated';
  }
): void {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(options.contentLength));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Accept-Ranges', 'none');
  res.setHeader(
    'Content-Disposition',
    buildSafeContentDisposition(options.disposition, options.filename)
  );

  if (options.pdfSource) {
    res.setHeader('X-Fahamni-Pdf-Source', options.pdfSource);
  }

  if (options.cacheMode === 'public-revalidate') {
    res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
  } else {
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}

export function decodeAndValidatePdfBase64(rawBase64: string): {
  buffer: Buffer;
  sha256Checksum: string;
} {
  const trimmed = String(rawBase64 || '').trim();
  if (!trimmed) {
    throw new DocumentStorageError(400, 'EMPTY_PDF_PAYLOAD', 'Empty PDF payload.');
  }

  let body = trimmed;
  if (trimmed.startsWith('data:')) {
    const match = /^data:application\/pdf(?:;[^,]*)?;base64,([\s\S]+)$/i.exec(trimmed);
    if (!match) {
      throw new DocumentStorageError(
        400,
        'INVALID_PDF_FORMAT',
        'Invalid file format: only genuine PDF files (%PDF-) are accepted.'
      );
    }
    body = match[1];
  } else if (trimmed.includes(',')) {
    throw new DocumentStorageError(
      400,
      'INVALID_PDF_BASE64',
      'Invalid file format: malformed Base64 payload.'
    );
  }

  const stripped = body.replace(/[\r\n\t ]+/g, '');
  if (stripped.length > MAX_PDF_BASE64_CHARS) {
    throw new DocumentStorageError(
      413,
      'PDF_TOO_LARGE',
      'PDF exceeds the maximum allowed size of 12 MB.'
    );
  }
  if (
    stripped.length < 4 ||
    stripped.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(stripped)
  ) {
    throw new DocumentStorageError(
      400,
      'INVALID_PDF_BASE64',
      'Invalid file format: malformed Base64 PDF payload.'
    );
  }

  const buffer = Buffer.from(stripped, 'base64');
  if (buffer.toString('base64') !== stripped) {
    throw new DocumentStorageError(
      400,
      'INVALID_PDF_BASE64',
      'Invalid file format: non-canonical Base64 PDF payload.'
    );
  }
  if (buffer.length < 32) {
    throw new DocumentStorageError(
      400,
      'PDF_TOO_SMALL',
      'Uploaded file is too small to be a valid PDF document.'
    );
  }
  if (buffer.length > MAX_PDF_BYTES) {
    throw new DocumentStorageError(
      413,
      'PDF_TOO_LARGE',
      'PDF exceeds the maximum allowed size of 12 MB.'
    );
  }

  // Strict PDF header signature verification (%PDF-1.x or %PDF-2.x at byte 0)
  const headerPrefix = buffer.subarray(0, 12).toString('ascii');
  if (!PDF_HEADER_RE.test(headerPrefix)) {
    throw new DocumentStorageError(
      400,
      'INVALID_PDF_SIGNATURE',
      'Invalid file format: only genuine PDF files (%PDF-) are accepted.'
    );
  }

  // Structural verification: require PDF objects, catalog/structure, and clean trailing %%EOF
  const latin1Sample = buffer.toString('latin1');
  if (
    !PDF_OBJECT_RE.test(latin1Sample) ||
    !PDF_ENDOBJ_RE.test(latin1Sample) ||
    !PDF_STRUCTURE_RE.test(latin1Sample)
  ) {
    throw new DocumentStorageError(
      400,
      'MALFORMED_PDF_STRUCTURE',
      'Invalid file format: malformed or incomplete PDF document structure.'
    );
  }

  const tailWindow = buffer.subarray(Math.max(0, buffer.length - 1024)).toString('latin1');
  if (!PDF_EOF_TAIL_RE.test(tailWindow)) {
    throw new DocumentStorageError(
      400,
      'MALFORMED_PDF_EOF',
      'Invalid file format: truncated PDF or unexpected trailing data after %%EOF.'
    );
  }

  // Reject PDFs containing active scripts, auto-open actions, launch triggers, or embedded payloads
  if (PDF_ACTIVE_CONTENT_RE.test(latin1Sample)) {
    throw new DocumentStorageError(
      400,
      'UNSAFE_PDF_ACTIVE_CONTENT',
      'Invalid file format: active PDF scripts or embedded executables are not permitted.'
    );
  }

  const sha256Checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  return { buffer, sha256Checksum };
}

function normalizeDocIdempotencyKey(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  return trimmed;
}

async function writeAndVerifyStagingFile(stagingPath: string, buffer: Buffer): Promise<void> {
  const fh = await fs.promises.open(stagingPath, 'wx', 0o640);
  try {
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesWritten } = await fh.write(buffer, offset, buffer.length - offset, offset);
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
  if (st.isSymbolicLink() || !st.isFile() || st.size !== buffer.length) {
    throw new DocumentStorageError(
      500,
      'STORAGE_VERIFY_FAILED',
      'Staged PDF file failed storage size verification.'
    );
  }
}

async function syncDirectoryBestEffort(dirPath: string): Promise<void> {
  let dirHandle: fs.promises.FileHandle | null = null;
  try {
    dirHandle = await fs.promises.open(dirPath, 'r');
    await dirHandle.sync();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // Some POSIX/virtual filesystems do not support fsync on directory FDs
    if (code !== 'EINVAL' && code !== 'EBADF' && code !== 'EPERM' && code !== 'EISDIR' && code !== 'ENOTSUP') {
      throw err;
    }
  } finally {
    if (dirHandle) {
      await dirHandle.close().catch(() => {});
    }
  }
}

async function promoteAndVerifyStagedFile(
  stagingPath: string,
  finalPath: string,
  expectedSizeBytes: number
): Promise<void> {
  await fs.promises.rename(stagingPath, finalPath);
  await syncDirectoryBestEffort(path.dirname(finalPath));
  const st = await fs.promises.lstat(finalPath);
  if (st.isSymbolicLink() || !st.isFile() || st.size !== expectedSizeBytes) {
    throw new DocumentStorageError(
      500,
      'STORAGE_PROMOTE_VERIFY_FAILED',
      'Promoted PDF file failed integrity verification.'
    );
  }
}

export async function saveValidatedPdfDocument(
  params: {
    fileBase64: string;
    originalFilename: string;
    uploadedByUid: string;
    visibility?: DocumentVisibility;
    idempotencyKey?: string | null;
    recordAudit?: boolean;
  },
  internalOptions?: {
    beforeStageWriteHook?: () => Promise<void>;
    beforeCommitHook?: () => Promise<void>;
  }
) {
  const { buffer, sha256Checksum } = decodeAndValidatePdfBase64(params.fileBase64);
  const safeFilename = sanitizePdfFilename(params.originalFilename);
  const idempotencyKey = normalizeDocIdempotencyKey(params.idempotencyKey);
  const storageKey = `${crypto.randomUUID()}.pdf`;

  ensureStorageDir();
  const stagingPath = resolveConfinedStagingPath(`${storageKey}.tmp`);
  const finalPath = resolveConfinedPath(storageKey);
  const releaseInFlightKeys = trackInFlightUploadKeys(storageKey);

  let promoted = false;
  try {
    if (internalOptions?.beforeStageWriteHook) {
      await internalOptions.beforeStageWriteHook();
    }

    // Stage and fsync validated file BEFORE opening the DB transaction
    await writeAndVerifyStagingFile(stagingPath, buffer);

    const doc = await db.transaction(async (tx) => {
      if (idempotencyKey) {
        const [existing] = await tx
          .select(documentMetadataColumns)
          .from(documents)
          .where(
            and(
              eq(documents.uploadedByUid, params.uploadedByUid),
              eq(documents.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);
        if (existing) {
          const existingPath = resolveConfinedPath(existing.storageKey);
          try {
            await assertConfinedExistingFile(existingPath, existing.sizeBytes);
          } catch (err) {
            if (err instanceof DocumentStorageError && err.code === 'DOCUMENT_FILE_MISSING') {
              const [binRow] = await tx
                .select({ pdfData: documents.pdfData })
                .from(documents)
                .where(eq(documents.id, existing.id))
                .limit(1);
              const dbBuf = normalizePdfBytea(binRow?.pdfData);
              if (!dbBuf) throw err;
              verifyPdfBufferIntegrity(dbBuf, existing.sizeBytes, existing.sha256Checksum);
            } else {
              throw err;
            }
          }
          return existing;
        }
      }

      const visibility: DocumentVisibility = params.visibility ?? 'AUTHENTICATED';
      const [inserted] = await tx
        .insert(documents)
        .values({
          storageKey,
          originalFilename: safeFilename,
          mimeType: 'application/pdf',
          sizeBytes: buffer.length,
          sha256Checksum,
          uploadedByUid: params.uploadedByUid,
          visibility,
          idempotencyKey,
          pdfData: buffer,
        })
        .returning(documentMetadataColumns);

      await promoteAndVerifyStagedFile(stagingPath, finalPath, buffer.length);
      promoted = true;

      if (params.recordAudit) {
        await recordAuditLog(
          {
            actorUid: params.uploadedByUid,
            action: 'ADMIN_UPLOAD_DOCUMENT',
            entityType: 'document',
            entityId: String(inserted.id),
            metadata: {
              originalFilename: inserted.originalFilename,
              sizeBytes: inserted.sizeBytes,
              visibility: inserted.visibility,
              sha256Prefix: inserted.sha256Checksum.slice(0, 12),
            },
          },
          tx
        );
      }

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return inserted;
    });

    if (!promoted) {
      await safeUnlinkFile(stagingPath);
    }

    return doc;
  } catch (error) {
    await safeUnlinkFile(stagingPath);
    if (promoted) {
      await safeUnlinkFile(finalPath);
    }
    if (error instanceof DocumentStorageError) {
      throw error;
    }
    logger.error('document_storage_error', { operation: 'saveValidatedPdfDocument', error });
    throw new DocumentStorageError(500, 'STORAGE_PERSIST_FAILED', 'Failed to store PDF document.', {
      cause: error,
    });
  } finally {
    releaseInFlightKeys();
  }
}

/**
 * Atomically validates, stages, stores PDF metadata, links it to the target exam
 * (or upserts the official/AI exam_solutions row without duplicate races), records
 * the audit log, and promotes the physical file — rolling back both DB rows and
 * disk files completely on any failure.
 */
export async function uploadAndLinkExamPdf(
  params: {
    examId: number;
    target: PdfLinkTarget;
    fileBase64: string;
    originalFilename: string;
    actorUid: string;
    visibility?: DocumentVisibility;
    idempotencyKey?: string | null;
  },
  internalOptions?: {
    beforeStageWriteHook?: () => Promise<void>;
    beforeFilePromoteHook?: () => Promise<void>;
    beforeCommitHook?: () => Promise<void>;
  }
) {
  const { buffer, sha256Checksum } = decodeAndValidatePdfBase64(params.fileBase64);
  const safeFilename = sanitizePdfFilename(params.originalFilename);
  const idempotencyKey = normalizeDocIdempotencyKey(params.idempotencyKey);
  const storageKey = `${crypto.randomUUID()}.pdf`;

  ensureStorageDir();
  const stagingPath = resolveConfinedStagingPath(`${storageKey}.tmp`);
  const finalPath = resolveConfinedPath(storageKey);
  const releaseInFlightKeys = trackInFlightUploadKeys(storageKey);

  let promoted = false;
  try {
    if (internalOptions?.beforeStageWriteHook) {
      await internalOptions.beforeStageWriteHook();
    }

    // Stage and fsync validated file before DB transaction to keep lock duration minimal
    await writeAndVerifyStagingFile(stagingPath, buffer);

    const result = await db.transaction(async (tx) => {
      // Lock the target exam row to serialize concurrent PDF uploads/links to the same exam
      const [examRow] = await tx
        .select()
        .from(exams)
        .where(eq(exams.id, params.examId))
        .for('update');

      if (!examRow) {
        throw new DocumentStorageError(404, 'EXAM_NOT_FOUND', 'Exam not found.');
      }

      // Check idempotency key inside transaction
      if (idempotencyKey) {
        const [existingDoc] = await tx
          .select(documentMetadataColumns)
          .from(documents)
          .where(
            and(
              eq(documents.uploadedByUid, params.actorUid),
              eq(documents.idempotencyKey, idempotencyKey)
            )
          )
          .limit(1);

        if (existingDoc) {
          const existingPath = resolveConfinedPath(existingDoc.storageKey);
          try {
            await assertConfinedExistingFile(existingPath, existingDoc.sizeBytes);
          } catch (err) {
            if (err instanceof DocumentStorageError && err.code === 'DOCUMENT_FILE_MISSING') {
              const [binRow] = await tx
                .select({ pdfData: documents.pdfData })
                .from(documents)
                .where(eq(documents.id, existingDoc.id))
                .limit(1);
              const dbBuf = normalizePdfBytea(binRow?.pdfData);
              if (!dbBuf) throw err;
              verifyPdfBufferIntegrity(dbBuf, existingDoc.sizeBytes, existingDoc.sha256Checksum);
            } else {
              throw err;
            }
          }
          return {
            document: existingDoc,
            link: {
              examId: params.examId,
              examSlug: examRow.slug,
              documentId: existingDoc.id,
              target: params.target,
            },
            idempotentReplay: true,
          };
        }
      }

      const visibility: DocumentVisibility = params.visibility ?? 'AUTHENTICATED';
      const [insertedDoc] = await tx
        .insert(documents)
        .values({
          storageKey,
          originalFilename: safeFilename,
          mimeType: 'application/pdf',
          sizeBytes: buffer.length,
          sha256Checksum,
          uploadedByUid: params.actorUid,
          visibility,
          idempotencyKey,
          pdfData: buffer,
        })
        .returning(documentMetadataColumns);

      const now = new Date();
      if (params.target === 'ORIGINAL_EXAM') {
        await tx
          .update(exams)
          .set({
            originalDocumentId: insertedDoc.id,
            updatedAt: now,
          })
          .where(eq(exams.id, params.examId));
      } else {
        const isOfficial = params.target === 'OFFICIAL_SOLUTION';
        const solutionType = isOfficial ? 'OFFICIAL_MINISTRY' : 'AI_GENERATED';
        const verificationStatus = isOfficial ? 'VERIFIED' : 'AI_ASSISTED';

        // Atomic UPSERT using unique (exam_id, is_official) — eliminates duplicate rows under concurrency
        await tx
          .insert(examSolutions)
          .values({
            examId: params.examId,
            solutionType,
            isOfficial,
            verificationStatus,
            summaryText: isOfficial
              ? 'Official Ministry / ONEC solution PDF uploaded by FAHAMNI Administration.'
              : 'AI-generated pedagogical solution PDF (distinct from official correction).',
            solutionDocumentId: insertedDoc.id,
            createdByUid: params.actorUid,
          })
          .onConflictDoUpdate({
            target: [examSolutions.examId, examSolutions.isOfficial],
            set: {
              solutionDocumentId: insertedDoc.id,
              solutionType,
              verificationStatus,
            },
          });
      }

      await recordAuditLog(
        {
          actorUid: params.actorUid,
          action: 'ADMIN_UPLOAD_EXAM_PDF',
          entityType: 'exam_document',
          entityId: String(insertedDoc.id),
          metadata: {
            examId: params.examId,
            examSlug: examRow.slug,
            target: params.target,
            visibility: insertedDoc.visibility,
            originalFilename: insertedDoc.originalFilename,
            sizeBytes: insertedDoc.sizeBytes,
            sha256Prefix: insertedDoc.sha256Checksum.slice(0, 12),
          },
        },
        tx
      );

      if (internalOptions?.beforeFilePromoteHook) {
        await internalOptions.beforeFilePromoteHook();
      }

      // Atomic POSIX rename promotes the staged PDF right before DB commit, then verifies file
      await promoteAndVerifyStagedFile(stagingPath, finalPath, buffer.length);
      promoted = true;

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        document: insertedDoc,
        link: {
          examId: params.examId,
          examSlug: examRow.slug,
          documentId: insertedDoc.id,
          target: params.target,
        },
        idempotentReplay: false,
      };
    });

    if (result.idempotentReplay) {
      await safeUnlinkFile(stagingPath);
    }

    return result;
  } catch (error) {
    // Always remove staged or promoted file if transaction failed or rolled back
    await safeUnlinkFile(stagingPath);
    if (promoted) {
      await safeUnlinkFile(finalPath);
    }
    if (error instanceof DocumentStorageError) {
      throw error;
    }
    logger.error('document_storage_error', { operation: 'uploadAndLinkExamPdf', error });
    throw new DocumentStorageError(
      500,
      'UPLOAD_LINK_FAILED',
      'Failed to upload and link PDF document to exam.',
      { cause: error }
    );
  } finally {
    releaseInFlightKeys();
  }
}

export async function linkPdfToExam(
  params: {
    examId: number;
    documentId: number;
    target: PdfLinkTarget;
    actorUid: string;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  try {
    return await db.transaction(async (tx) => {
      const [examRow] = await tx
        .select()
        .from(exams)
        .where(eq(exams.id, params.examId))
        .for('update');

      if (!examRow) {
        throw new DocumentStorageError(404, 'EXAM_NOT_FOUND', 'Exam not found.');
      }

      const [docRow] = await tx
        .select(documentMetadataColumns)
        .from(documents)
        .where(eq(documents.id, params.documentId))
        .limit(1);

      if (!docRow) {
        throw new DocumentStorageError(404, 'DOCUMENT_NOT_FOUND', 'Document not found.');
      }

      // Ensure backing physical file or Neon PostgreSQL binary payload actually exists and passes integrity before linking
      const docPath = resolveConfinedPath(docRow.storageKey);
      try {
        await assertConfinedExistingFile(docPath, docRow.sizeBytes);
      } catch (err) {
        if (err instanceof DocumentStorageError && err.code === 'DOCUMENT_FILE_MISSING') {
          const [binaryRow] = await tx
            .select({ pdfData: documents.pdfData })
            .from(documents)
            .where(eq(documents.id, params.documentId))
            .limit(1);
          const dbBuf = normalizePdfBytea(binaryRow?.pdfData);
          if (!dbBuf) {
            throw err;
          }
          verifyPdfBufferIntegrity(dbBuf, docRow.sizeBytes, docRow.sha256Checksum);
        } else {
          throw err;
        }
      }

      if (params.target === 'ORIGINAL_EXAM') {
        await tx
          .update(exams)
          .set({
            originalDocumentId: params.documentId,
            updatedAt: new Date(),
          })
          .where(eq(exams.id, params.examId));
      } else {
        const isOfficial = params.target === 'OFFICIAL_SOLUTION';
        const solutionType = isOfficial ? 'OFFICIAL_MINISTRY' : 'AI_GENERATED';
        const verificationStatus = isOfficial ? 'VERIFIED' : 'AI_ASSISTED';

        await tx
          .insert(examSolutions)
          .values({
            examId: params.examId,
            solutionType,
            isOfficial,
            verificationStatus,
            summaryText: isOfficial
              ? 'Official Ministry / ONEC solution PDF uploaded by FAHAMNI Administration.'
              : 'AI-generated pedagogical solution PDF (distinct from official correction).',
            solutionDocumentId: params.documentId,
            createdByUid: params.actorUid,
          })
          .onConflictDoUpdate({
            target: [examSolutions.examId, examSolutions.isOfficial],
            set: {
              solutionDocumentId: params.documentId,
              solutionType,
              verificationStatus,
            },
          });
      }

      await recordAuditLog(
        {
          actorUid: params.actorUid,
          action: 'ADMIN_UPLOAD_EXAM_PDF',
          entityType: 'exam_document',
          entityId: String(params.documentId),
          metadata: {
            examId: params.examId,
            examSlug: examRow.slug,
            target: params.target,
          },
        },
        tx
      );

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        examId: params.examId,
        examSlug: examRow.slug,
        documentId: params.documentId,
        target: params.target,
      };
    });
  } catch (error) {
    if (error instanceof DocumentStorageError) {
      throw error;
    }
    logger.error('db_error', { operation: 'linkPdfToExam', error });
    throw new DocumentStorageError(500, 'LINK_FAILED', 'Failed to link PDF document to exam.', {
      cause: error,
    });
  }
}

export function restoreDocumentFromExamDocArchive(storageKey: string, originalFilename: string): boolean {
  if (!originalFilename || !originalFilename.endsWith('.pdf')) return false;

  let targetPath: string;
  try {
    targetPath = resolveConfinedPath(storageKey);
  } catch {
    return false;
  }

  if (fs.existsSync(targetPath)) return true;

  const examDocDir = path.resolve(process.cwd(), 'exam_doc');
  if (!fs.existsSync(examDocDir)) return false;

  let foundPath: string | null = null;
  function scan(dir: string) {
    if (foundPath) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scan(full);
      } else if (entry.isFile() && entry.name.toLowerCase() === originalFilename.toLowerCase()) {
        foundPath = full;
        return;
      }
    }
  }

  scan(examDocDir);

  if (foundPath && fs.existsSync(foundPath)) {
    try {
      const buf = fs.readFileSync(foundPath);
      if (buf.length > 500) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, buf);
        logger.info('self_healing_storage_restored', { storageKey, originalFilename, foundPath });
        return true;
      }
    } catch {}
  }

  return false;
}

type LocatedDocumentSource =
  | {
      kind: 'disk';
      doc: DocumentMetadataRecord;
      realPath: string;
      sizeBytes: number;
      cacheMode: PdfCacheMode;
    }
  | {
      kind: 'db';
      doc: DocumentMetadataRecord;
      buffer: Buffer;
      sizeBytes: number;
      cacheMode: PdfCacheMode;
    };

async function authorizeAndLocateDocument(
  docId: number,
  account: HydratedUserAccount | null
): Promise<LocatedDocumentSource | null> {
  const [doc] = await db
    .select(documentMetadataColumns)
    .from(documents)
    .where(eq(documents.id, docId))
    .limit(1);
  if (!doc) {
    if (!account) {
      throw new DocumentStorageError(
        401,
        'AUTH_REQUIRED',
        'Authentication required to access this document.'
      );
    }
    return null;
  }

  const visibility = doc.visibility;
  if (visibility !== 'PUBLIC' && visibility !== 'AUTHENTICATED' && visibility !== 'PRIVATE') {
    throw new DocumentStorageError(403, 'INVALID_VISIBILITY', 'Forbidden: document access restricted.');
  }

  if (visibility === 'PRIVATE') {
    if (!account) {
      throw new DocumentStorageError(
        401,
        'AUTH_REQUIRED',
        'Authentication required to access this private document.'
      );
    }
    if (account.role !== 'ADMIN' && doc.uploadedByUid !== account.uid) {
      void recordAuditLog({
        actorUid: account.uid,
        action: 'DOCUMENT_ACCESS_DENIED',
        entityType: 'document',
        entityId: String(docId),
        metadata: {
          visibility: doc.visibility,
          reason: 'PRIVATE_VISIBILITY_DENIED',
        },
      });
      throw new DocumentStorageError(
        403,
        'PRIVATE_DOCUMENT_FORBIDDEN',
        'Forbidden: you do not have permission to access this private document.'
      );
    }
  } else if (visibility === 'AUTHENTICATED') {
    if (!account) {
      throw new DocumentStorageError(
        401,
        'AUTH_REQUIRED',
        'Authentication required to access this document.'
      );
    }
  }

  // Prevent non-admin/anonymous users from bypassing exam publication rules via direct document lookup
  let hasUnpublishedOnlyLink = false;
  if (!account || account.role !== 'ADMIN') {
    const [directLinkedExams, solutionLinkedExams] = await Promise.all([
      db
        .select({ publicationStatus: exams.publicationStatus })
        .from(exams)
        .where(eq(exams.originalDocumentId, docId)),
      db
        .select({ publicationStatus: exams.publicationStatus })
        .from(examSolutions)
        .innerJoin(exams, eq(examSolutions.examId, exams.id))
        .where(eq(examSolutions.solutionDocumentId, docId)),
    ]);
    const allLinked = [...directLinkedExams, ...solutionLinkedExams];
    if (allLinked.length > 0 && !allLinked.some((e) => e.publicationStatus === 'PUBLISHED')) {
      hasUnpublishedOnlyLink = true;
      if (!account) {
        throw new DocumentStorageError(
          401,
          'AUTH_REQUIRED',
          'Authentication required to access this document.'
        );
      }
      void recordAuditLog({
        actorUid: account.uid,
        action: 'DOCUMENT_ACCESS_DENIED',
        entityType: 'document',
        entityId: String(docId),
        metadata: {
          visibility: doc.visibility,
          reason: 'UNPUBLISHED_EXAM_DOCUMENT',
        },
      });
      throw new DocumentStorageError(
        403,
        'UNPUBLISHED_EXAM_DOCUMENT',
        'Forbidden: this document belongs to an unpublished exam.'
      );
    }
  }

  const cacheMode: PdfCacheMode =
    visibility === 'PUBLIC' && !hasUnpublishedOnlyLink ? 'public-revalidate' : 'no-store';

  const filePath = resolveConfinedPath(doc.storageKey);
  let verified: { realPath: string; sizeBytes: number };
  try {
    verified = await assertConfinedExistingFile(filePath, doc.sizeBytes);
    return {
      kind: 'disk',
      doc,
      realPath: verified.realPath,
      sizeBytes: verified.sizeBytes,
      cacheMode,
    };
  } catch (err) {
    if (err instanceof DocumentStorageError && err.code === 'DOCUMENT_FILE_MISSING') {
      const restored = restoreDocumentFromExamDocArchive(doc.storageKey, doc.originalFilename);
      if (restored) {
        verified = await assertConfinedExistingFile(filePath);
        return {
          kind: 'disk',
          doc,
          realPath: verified.realPath,
          sizeBytes: verified.sizeBytes,
          cacheMode,
        };
      }

      const [binaryRow] = await db
        .select({ pdfData: documents.pdfData })
        .from(documents)
        .where(eq(documents.id, docId))
        .limit(1);
      const dbBuffer = normalizePdfBytea(binaryRow?.pdfData);
      if (dbBuffer) {
        verifyPdfBufferIntegrity(dbBuffer, doc.sizeBytes, doc.sha256Checksum);
        await bestEffortCachePdfToDisk(doc.storageKey, dbBuffer);
        return {
          kind: 'db',
          doc,
          buffer: dbBuffer,
          sizeBytes: dbBuffer.length,
          cacheMode,
        };
      }

      logger.warn('document_file_missing', { docId: doc.id, storageKey: doc.storageKey });
      return null;
    }
    throw err;
  }
}

export async function getDocumentStreamForUser(
  docId: number,
  account: HydratedUserAccount | null
): Promise<{
  doc: DocumentMetadataRecord;
  filePath: string;
  sizeBytes: number;
  cacheMode: PdfCacheMode;
  createReadStream: () => Readable;
} | null> {
  try {
    const located = await authorizeAndLocateDocument(docId, account);
    if (!located) return null;

    if (located.kind === 'db') {
      return {
        doc: located.doc,
        filePath: resolveConfinedPath(located.doc.storageKey),
        sizeBytes: located.sizeBytes,
        cacheMode: located.cacheMode,
        createReadStream: () => Readable.from(located.buffer),
      };
    }

    // Verify full cryptographic SHA-256 integrity before streaming headers or bytes to the client
    const actualSha256 = await computeFileSha256Streaming(located.realPath);
    if (actualSha256 !== located.doc.sha256Checksum) {
      throw new DocumentStorageError(
        500,
        'DOCUMENT_CHECKSUM_MISMATCH',
        'Stored PDF failed cryptographic checksum verification.'
      );
    }

    return {
      doc: located.doc,
      filePath: located.realPath,
      sizeBytes: located.sizeBytes,
      cacheMode: located.cacheMode,
      createReadStream: () => fs.createReadStream(located.realPath, { highWaterMark: 64 * 1024 }),
    };
  } catch (error) {
    if (error instanceof DocumentStorageError) {
      throw error;
    }
    logger.error('document_storage_error', { operation: 'prepareDocumentStream', error });
    throw new DocumentStorageError(
      500,
      'DOCUMENT_READ_FAILED',
      'Unable to read stored PDF document.',
      { cause: error }
    );
  }
}

export async function getDocumentBinaryForUser(
  docId: number,
  account: HydratedUserAccount | null
): Promise<{
  doc: DocumentMetadataRecord;
  buffer: Buffer;
  cacheMode: PdfCacheMode;
} | null> {
  try {
    const located = await authorizeAndLocateDocument(docId, account);
    if (!located) return null;

    if (located.kind === 'db') {
      return {
        doc: located.doc,
        buffer: located.buffer,
        cacheMode: located.cacheMode,
      };
    }

    const buffer = await fs.promises.readFile(located.realPath);
    verifyPdfBufferIntegrity(buffer, located.doc.sizeBytes, located.doc.sha256Checksum);

    return { doc: located.doc, buffer, cacheMode: located.cacheMode };
  } catch (error) {
    if (error instanceof DocumentStorageError) {
      throw error;
    }
    logger.error('document_storage_error', { operation: 'readDocumentBinary', error });
    throw new DocumentStorageError(
      500,
      'DOCUMENT_READ_FAILED',
      'Unable to read stored PDF document.',
      { cause: error }
    );
  }
}

export async function incrementExamDownloadCount(examId: number): Promise<void> {
  try {
    await db
      .update(exams)
      .set({ downloadCount: sql`${exams.downloadCount} + 1` })
      .where(eq(exams.id, examId));
  } catch (error) {
    logger.error('db_error', { operation: 'incrementExamDownloadCount', error });
  }
}

export async function getExamForPdfStream(examKey: string) {
  try {
    const numericId = /^\d+$/.test(examKey) ? Number(examKey) : null;
    const whereClause = numericId !== null ? eq(exams.id, numericId) : eq(exams.slug, examKey);

    const rows = await db
      .select({
        exam: exams,
        subjectName: subjects.name,
        branchName: branches.name,
        universityName: universities.name,
        facultyName: faculties.name,
        departmentName: departments.name,
      })
      .from(exams)
      .leftJoin(subjects, eq(exams.subjectId, subjects.id))
      .leftJoin(branches, eq(exams.branchId, branches.id))
      .leftJoin(universities, eq(exams.universityId, universities.id))
      .leftJoin(faculties, eq(exams.facultyId, faculties.id))
      .leftJoin(departments, eq(exams.departmentId, departments.id))
      .where(whereClause)
      .limit(1);

    if (rows.length === 0) return null;

    const row = rows[0];
    const solutions = await db
      .select()
      .from(examSolutions)
      .where(eq(examSolutions.examId, row.exam.id));

    return {
      exam: {
        ...row.exam,
        subjectName: row.subjectName ?? 'General',
        branchName: row.branchName ?? 'Toutes filieres',
        universityName: row.universityName ?? null,
        facultyName: row.facultyName ?? null,
        departmentName: row.departmentName ?? null,
      },
      solutions,
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getExamForPdfStream', error });
    throw new Error('Unable to load exam for PDF streaming.', { cause: error });
  }
}

export async function listDocumentsForAdmin() {
  try {
    const [docRows, examRows, solRows] = await Promise.all([
      db
        .select({
          doc: documentMetadataColumns,
          uploaderName: profiles.fullName,
          uploaderEmail: profiles.email,
        })
        .from(documents)
        .leftJoin(profiles, eq(documents.uploadedByUid, profiles.uid))
        .orderBy(desc(documents.createdAt)),
      db
        .select({
          id: exams.id,
          slug: exams.slug,
          title: exams.title,
          program: exams.program,
          year: exams.year,
          originalDocumentId: exams.originalDocumentId,
        })
        .from(exams)
        .orderBy(desc(exams.year), desc(exams.id)),
      db
        .select({
          examId: examSolutions.examId,
          isOfficial: examSolutions.isOfficial,
          solutionType: examSolutions.solutionType,
          solutionDocumentId: examSolutions.solutionDocumentId,
        })
        .from(examSolutions),
    ]);

    const examById = new Map(examRows.map((e) => [e.id, e]));
    const linksByDocId = new Map<number, { examId: number; examTitle: string; linkKind: string }[]>();

    for (const ex of examRows) {
      if (ex.originalDocumentId) {
        const list = linksByDocId.get(ex.originalDocumentId) ?? [];
        list.push({ examId: ex.id, examTitle: ex.title, linkKind: 'ORIGINAL_EXAM' });
        linksByDocId.set(ex.originalDocumentId, list);
      }
    }
    for (const sol of solRows) {
      if (sol.solutionDocumentId) {
        const ex = examById.get(sol.examId);
        const list = linksByDocId.get(sol.solutionDocumentId) ?? [];
        list.push({
          examId: sol.examId,
          examTitle: ex?.title ?? `Exam #${sol.examId}`,
          linkKind: sol.isOfficial ? 'OFFICIAL_SOLUTION' : 'AI_SOLUTION',
        });
        linksByDocId.set(sol.solutionDocumentId, list);
      }
    }

    return {
      documents: docRows.map((r) => ({
        id: r.doc.id,
        originalFilename: r.doc.originalFilename,
        mimeType: r.doc.mimeType,
        sizeBytes: r.doc.sizeBytes,
        sha256Prefix: r.doc.sha256Checksum.slice(0, 12),
        visibility: r.doc.visibility,
        uploaderName: r.uploaderName ?? 'Admin',
        uploaderEmail: r.uploaderEmail ?? '',
        createdAt: r.doc.createdAt,
        linkedTo: linksByDocId.get(r.doc.id) ?? [],
      })),
      exams: examRows.map((e) => ({
        id: e.id,
        slug: e.slug,
        title: e.title,
        program: e.program,
        year: e.year,
        hasUploadedOriginal: Boolean(e.originalDocumentId),
      })),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'listDocumentsForAdmin', error });
    throw new Error('Unable to load admin documents list.', { cause: error });
  }
}

/**
 * Atomically unlinks any exam / solution references, deletes the document metadata row,
 * and writes the audit record inside a single transaction; removes the physical PDF file
 * strictly AFTER the DB commit succeeds (any crash between commit and unlink is recovered
 * by reconcileOrphanedDocumentFiles).
 */
export async function deleteDocumentForAdmin(
  docId: number,
  actorUid: string,
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
): Promise<boolean> {
  try {
    const deletedDoc = await db.transaction(async (tx) => {
      const [doc] = await tx
        .select(documentMetadataColumns)
        .from(documents)
        .where(eq(documents.id, docId))
        .for('update');

      if (!doc) return null;

      // Lock & explicitly clear all referencing rows inside the transaction so zero broken refs remain
      const now = new Date();
      const unlinkedExams = await tx
        .update(exams)
        .set({ originalDocumentId: null, updatedAt: now })
        .where(eq(exams.originalDocumentId, docId))
        .returning({ id: exams.id });

      const unlinkedSolutions = await tx
        .update(examSolutions)
        .set({ solutionDocumentId: null })
        .where(eq(examSolutions.solutionDocumentId, docId))
        .returning({ id: examSolutions.id, examId: examSolutions.examId });

      await tx.delete(documents).where(eq(documents.id, docId));

      await recordAuditLog(
        {
          actorUid,
          action: 'ADMIN_DELETE_DOCUMENT',
          entityType: 'document',
          entityId: String(docId),
          metadata: {
            originalFilename: doc.originalFilename,
            sizeBytes: doc.sizeBytes,
            storageKey: doc.storageKey,
            visibility: doc.visibility,
            unlinkedExamIds: unlinkedExams.map((e) => e.id),
            unlinkedSolutionIds: unlinkedSolutions.map((s) => s.id),
          },
        },
        tx
      );

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return doc;
    });

    if (!deletedDoc) return false;

    // Physical file deletion runs strictly AFTER DB commit; orphan reconciler catches crashes here
    const targetPath = resolveConfinedPath(deletedDoc.storageKey);
    await safeUnlinkFile(targetPath);

    return true;
  } catch (error) {
    logger.error('db_error', { operation: 'deleteDocumentForAdmin', error });
    throw new Error('Unable to delete PDF document.', { cause: error });
  }
}

/**
 * Crash-recovery reconciliation between filesystem storage (`storage/documents`)
 * and PostgreSQL `documents`. Removes symlinks immediately without following targets,
 * removes stale `.tmp` staging files and orphaned `.pdf` files whose DB metadata row
 * was rolled back or deleted, cleans unexpected stray files past the grace period,
 * and reports any DB rows whose backing disk file is missing.
 */
export async function reconcileOrphanedDocumentFiles(options?: {
  gracePeriodMs?: number;
  actorUid?: string;
  signal?: AbortSignal;
  beforeEntryStep?: () => Promise<void> | void;
  storageRootOverride?: string;
  queryKnownKeys?: () => Promise<string[]>;
  verifyKeyInDb?: (storageKey: string) => Promise<boolean>;
}): Promise<{
  removedTempFiles: string[];
  removedOrphanPdfFiles: string[];
  removedSymlinks: string[];
  missingDiskFiles: string[];
}> {
  if (options?.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('Document orphan reconciliation aborted.');
  }
  const realRoot = resolveExistingStorageDir(options?.storageRootOverride);
  const gracePeriodMs = Math.max(0, options?.gracePeriodMs ?? 5 * 60 * 1000);
  const cutoffMs = Date.now() - gracePeriodMs;

  // Fail closed: if PostgreSQL cannot be queried, abort BEFORE reading/mutating any disk files
  const knownKeyList = options?.queryKnownKeys
    ? await options.queryKnownKeys()
    : (await db.select({ storageKey: documents.storageKey }).from(documents)).map(
        (r) => r.storageKey
      );
  const knownKeys = new Set(knownKeyList);

  let entries: string[];
  try {
    entries = await fs.promises.readdir(realRoot);
  } catch (err) {
    throw new DocumentStorageError(
      503,
      'DOCUMENT_STORAGE_UNAVAILABLE',
      'Unable to list document storage directory during reconciliation.',
      { cause: err }
    );
  }
  const diskPdfKeys = new Set<string>();
  const removedTempFiles: string[] = [];
  const removedOrphanPdfFiles: string[] = [];
  const removedSymlinks: string[] = [];

  for (const name of entries) {
    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('Document orphan reconciliation aborted.');
    }
    if (options?.beforeEntryStep) {
      await options.beforeEntryStep();
    }
    if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) {
      continue;
    }

    const fullPath = path.resolve(realRoot, name);
    if (path.dirname(fullPath) !== realRoot || !fullPath.startsWith(realRoot + path.sep)) {
      continue;
    }

    let lstat: fs.Stats;
    try {
      lstat = await fs.promises.lstat(fullPath);
    } catch {
      continue;
    }

    // Never follow symlinks inside storage root — remove the symlink entry itself immediately
    if (lstat.isSymbolicLink()) {
      await safeUnlinkFile(fullPath);
      removedSymlinks.push(name);
      continue;
    }

    if (!lstat.isFile()) {
      continue;
    }

    // Never touch files actively being staged or committed by an in-flight upload
    if (inFlightStorageKeys.has(name)) {
      if (SAFE_STORAGE_KEY_RE.test(name)) {
        diskPdfKeys.add(name);
      }
      continue;
    }

    const isTmp = SAFE_STAGING_KEY_RE.test(name);
    const isPdf = SAFE_STORAGE_KEY_RE.test(name);
    const pastGracePeriod = gracePeriodMs === 0 || lstat.mtimeMs <= cutoffMs;

    if (isTmp) {
      if (pastGracePeriod) {
        await safeUnlinkFile(fullPath);
        removedTempFiles.push(name);
      }
      continue;
    }

    if (!isPdf) {
      // Remove unexpected non-PDF stray files inside confined storage once past grace period
      if (pastGracePeriod) {
        await safeUnlinkFile(fullPath);
        removedOrphanPdfFiles.push(name);
      }
      continue;
    }

    if (!knownKeys.has(name) && pastGracePeriod) {
      // Fail closed: re-verify against PostgreSQL right before unlink to protect concurrent uploads
      // committed after the initial snapshot (including across replicas on a shared POSIX volume).
      // Any DB error aborts before unlinking the candidate file.
      const existsInDb = options?.verifyKeyInDb
        ? await options.verifyKeyInDb(name)
        : Boolean(
            (
              await db
                .select({ id: documents.id })
                .from(documents)
                .where(eq(documents.storageKey, name))
                .limit(1)
            )[0]
          );
      if (existsInDb || inFlightStorageKeys.has(name)) {
        knownKeys.add(name);
        diskPdfKeys.add(name);
        continue;
      }
      await safeUnlinkFile(fullPath);
      removedOrphanPdfFiles.push(name);
      continue;
    }

    if (knownKeys.has(name)) {
      if (lstat.size === 0) {
        // Zero-byte corrupted file cannot be served; mark as missing and clean up
        if (pastGracePeriod) {
          await safeUnlinkFile(fullPath);
          removedOrphanPdfFiles.push(name);
        }
      } else {
        diskPdfKeys.add(name);
      }
    }
  }

  const missingDiskFiles: string[] = [];
  for (const key of knownKeys) {
    if (!diskPdfKeys.has(key)) {
      missingDiskFiles.push(key);
    }
  }

  if (options?.actorUid) {
    await recordAuditLog({
      actorUid: options.actorUid,
      action: 'ADMIN_RECONCILE_DOCUMENTS',
      entityType: 'document_storage',
      entityId: 'storage_documents',
      metadata: {
        removedTempCount: removedTempFiles.length,
        removedOrphanPdfCount: removedOrphanPdfFiles.length,
        removedSymlinkCount: removedSymlinks.length,
        missingDiskCount: missingDiskFiles.length,
      },
    });
  }

  return {
    removedTempFiles,
    removedOrphanPdfFiles,
    removedSymlinks,
    missingDiskFiles,
  };
}

// ============================================================================
// STANDARDS-COMPLIANT %PDF-1.4 BINARY GENERATOR FOR ARCHIVE SHEETS
// ============================================================================

function toPdfAscii(input: string): string {
  const normalized = input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return normalized
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLines(text: string, maxChars: number): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function generateOfficialExamPdfBuffer(
  detail: NonNullable<Awaited<ReturnType<typeof getExamForPdfStream>>>,
  kind: 'exam' | 'official_solution' | 'ai_solution'
): Buffer {
  const { exam, solutions } = detail;
  const officialSol = solutions.find((s) => s.isOfficial || s.solutionType === 'OFFICIAL_MINISTRY');
  const aiSol = solutions.find((s) => !s.isOfficial || s.solutionType === 'AI_GENERATED');

  const isOfficialSol = kind === 'official_solution';
  const isAiSol = kind === 'ai_solution';

  const headerTitle = isOfficialSol
    ? 'CORRIGE TYPE OFFICIEL — MINISTERE / ONEC (VERIFIE)'
    : isAiSol
      ? 'GUIDE PEDAGOGIQUE GENERE PAR IA (DISTINCT DU CORRIGE OFFICIEL)'
      : 'SUJET D EXAMEN OFFICIEL — ARCHIVE ALGERIENNE FAHAMNI';

  const accentRgb = isOfficialSol
    ? '0.00 0.42 0.35' // Emerald #006b58
    : isAiSol
      ? '0.25 0.28 0.72' // Indigo AI distinction
      : '0.00 0.25 0.69'; // Cobalt #0041b1

  const durationHrs = `${Math.floor(exam.durationMinutes / 60)}h${
    exam.durationMinutes % 60 > 0 ? String(exam.durationMinutes % 60).padStart(2, '0') : '00'
  }`;

  const bodyLines: { text: string; bold?: boolean; size?: number; color?: string; gap?: number }[] = [
    { text: exam.title, bold: true, size: 15, color: '0.06 0.10 0.22', gap: 18 },
    {
      text: `Programme: ${exam.program} ${exam.year}  |  Session: ${exam.sessionLabel}  |  Statut: ${exam.verificationStatus}`,
      bold: false,
      size: 10,
      color: '0.28 0.33 0.42',
      gap: 15,
    },
    {
      text: `Matiere: ${exam.subjectName}  |  Filiere: ${exam.branchName}  |  Coefficient: ${exam.coeff}  |  Duree: ${durationHrs}`,
      bold: false,
      size: 10,
      color: '0.28 0.33 0.42',
      gap: 15,
    },
  ];

  if (exam.universityName) {
    bodyLines.push({
      text: `Universite: ${exam.universityName}${exam.facultyName ? ` — ${exam.facultyName}` : ''}`,
      bold: false,
      size: 10,
      color: '0.20 0.26 0.38',
      gap: 14,
    });
    if (exam.departmentName || exam.specialty || exam.semester) {
      bodyLines.push({
        text: `Departement: ${exam.departmentName || '-'}  |  Specialite: ${exam.specialty || '-'}  |  Semestre: ${exam.semester || '-'}`,
        bold: false,
        size: 10,
        color: '0.20 0.26 0.38',
        gap: 16,
      });
    }
  }

  bodyLines.push({
    text: `Source officielle: ${exam.source}`,
    bold: true,
    size: 9.5,
    color: accentRgb,
    gap: 20,
  });

  const topics = Array.isArray(exam.topicsJson) ? exam.topicsJson : [];
  if (topics.length > 0) {
    bodyLines.push({ text: 'NOTIONS ET CHAPITRES EVALUES', bold: true, size: 11, color: accentRgb, gap: 15 });
    for (const topicLine of wrapLines(topics.join('  •  '), 82)) {
      bodyLines.push({ text: topicLine, size: 10, color: '0.15 0.18 0.26', gap: 14 });
    }
    bodyLines.push({ text: '', size: 8, gap: 8 });
  }

  if (isOfficialSol) {
    bodyLines.push({
      text: '1. BAREME OFFICIEL ET SYNTHESE DU CORRIGE MINISTERE / ONEC',
      bold: true,
      size: 11.5,
      color: accentRgb,
      gap: 16,
    });
    const summary =
      officialSol?.summaryText ||
      'Corrige officiel structure selon le bareme national ONEC (precision 0.25 point par etape de demonstration).';
    for (const line of wrapLines(summary, 82)) {
      bodyLines.push({ text: line, size: 10.5, color: '0.10 0.14 0.22', gap: 15 });
    }
    bodyLines.push({ text: '', size: 8, gap: 10 });
    bodyLines.push({
      text: '2. CRITERES DE NOTATION EXIGES PAR LES CORRECTEURS',
      bold: true,
      size: 11,
      color: accentRgb,
      gap: 15,
    });
    const criteria = [
      '- Enoncer explicitement les hypotheses avant d appliquer un theoreme (TVI, recurrence, lois de Newton, etc.).',
      '- Presenter les calculs intermediaires clairs et encadrer le resultat final avec les unites SI exactes.',
      '- Pour les etudes de fonctions : domaine de definition, limites aux bornes, derivee, signe et tableau complet.',
      '- Toute methode scientifiquement rigoureuse et justifiee est acceptee par le bareme officiel.',
    ];
    for (const item of criteria) {
      for (const line of wrapLines(item, 82)) {
        bodyLines.push({ text: line, size: 10, color: '0.18 0.22 0.30', gap: 14 });
      }
    }
  } else if (isAiSol) {
    bodyLines.push({
      text: 'AVERTISSEMENT : CONTENU PEDAGOGIQUE GENERE PAR IA FAHAMNI',
      bold: true,
      size: 11,
      color: accentRgb,
      gap: 15,
    });
    const aiSummary =
      aiSol?.summaryText ||
      'Explication pedagogique detaillee par l intelligence artificielle FAHAMNI pour accompagner votre revision. Ce document est clairement distingue du corrige officiel du ministere.';
    for (const line of wrapLines(aiSummary, 82)) {
      bodyLines.push({ text: line, size: 10.5, color: '0.12 0.16 0.26', gap: 15 });
    }
    bodyLines.push({ text: '', size: 8, gap: 10 });
    bodyLines.push({
      text: 'STRATEGIE DE REVISION RECOMMANDEE PAR FAHAMNI AI',
      bold: true,
      size: 11,
      color: accentRgb,
      gap: 15,
    });
    const tips = [
      '1. Lisez integralement l enonce pendant 10 minutes avant de commencer la redaction.',
      '2. Reperez les questions independantes afin de securiser les points rapides du bareme.',
      '3. Utilisez l Inspecteur AI dans le lecteur Cote-a-Cote pour verifier chaque etape et eviter les pieges classiques.',
    ];
    for (const tip of tips) {
      for (const line of wrapLines(tip, 82)) {
        bodyLines.push({ text: line, size: 10, color: '0.18 0.22 0.30', gap: 14 });
      }
    }
  } else {
    bodyLines.push({
      text: 'CONSIGNES OFFICIELLES DE L EPREUVE',
      bold: true,
      size: 11.5,
      color: accentRgb,
      gap: 16,
    });
    const instructions = [
      `Le candidat doit traiter l ensemble des exercices du sujet dans la duree impartie (${durationHrs}).`,
      'La qualite de la redaction, la clarte des justifications mathematiques/scientifiques et la precision des unites sont evaluees.',
      'Les calculatrices non programmables sont autorisees conformement aux directives officielles.',
    ];
    for (const inst of instructions) {
      for (const line of wrapLines(inst, 82)) {
        bodyLines.push({ text: `- ${line}`, size: 10, color: '0.15 0.19 0.28', gap: 14 });
      }
    }
    bodyLines.push({ text: '', size: 8, gap: 12 });
    bodyLines.push({
      text: 'STRUCTURE DES EXERCICES DU SUJET',
      bold: true,
      size: 11.5,
      color: accentRgb,
      gap: 16,
    });
    const topicList = topics.length > 0 ? topics : ['Exercice 1 — Fondamentaux', 'Exercice 2 — Analyse', 'Exercice 3 — Synthese'];
    topicList.forEach((topic, idx) => {
      bodyLines.push({
        text: `Exercice ${idx + 1} : ${topic}`,
        bold: true,
        size: 10.5,
        color: '0.08 0.12 0.24',
        gap: 15,
      });
      bodyLines.push({
        text: `Traiter les questions d analyse, de demonstration et d application portant sur : ${topic}. Justifier chaque resultat.`,
        size: 9.5,
        color: '0.26 0.30 0.38',
        gap: 16,
      });
    });
  }

  // Build PDF content stream (A4: 595 x 842 pt)
  const ops: string[] = [];
  // Top official header box
  ops.push(`${accentRgb} rg`);
  ops.push('42 752 511 56 re f');
  ops.push('1 1 1 rg');
  ops.push('BT /F2 10 Tf 56 788 Td (REPUBLIQUE ALGERIENNE DEMOCRATIQUE ET POPULAIRE — FAHAMNI) Tj ET');
  ops.push(`BT /F2 11 Tf 56 768 Td (${toPdfAscii(headerTitle)}) Tj ET`);

  // Subtle metadata divider line
  ops.push('0.86 0.89 0.95 RG 1 w 42 738 m 553 738 l S');

  let y = 716;
  for (const item of bodyLines) {
    if (y < 76) break;
    if (item.text) {
      const font = item.bold ? '/F2' : '/F1';
      const size = item.size ?? 10;
      const color = item.color ?? '0.1 0.12 0.2';
      ops.push(`${color} rg`);
      ops.push(`BT ${font} ${size} Tf 48 ${y} Td (${toPdfAscii(item.text)}) Tj ET`);
    }
    y -= item.gap ?? 14;
  }

  // Footer
  ops.push('0.86 0.89 0.95 RG 0.8 w 42 54 m 553 54 l S');
  ops.push('0.40 0.45 0.54 rg');
  ops.push(
    `BT /F1 8.5 Tf 48 38 Td (${toPdfAscii(`FAHAMNI Digital Exam Archive | Ref: ${exam.slug} | Verification: ${exam.verificationStatus}`)}) Tj ET`
  );
  ops.push('BT /F2 8.5 Tf 508 38 Td (Page 1 / 1) Tj ET');

  const streamData = ops.join('\n');
  const streamByteLen = Buffer.byteLength(streamData, 'latin1');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamByteLen} >>\nstream\n${streamData}\nendstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const chunks: Buffer[] = [Buffer.from(header, 'latin1')];
  const offsets: number[] = [0];
  let currentOffset = chunks[0].length;

  for (const obj of objects) {
    offsets.push(currentOffset);
    const buf = Buffer.from(obj, 'latin1');
    chunks.push(buf);
    currentOffset += buf.length;
  }

  const xrefStart = currentOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'latin1'));

  return Buffer.concat(chunks);
}
