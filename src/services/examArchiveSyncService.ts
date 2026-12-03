import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  auditLogs,
  branches,
  documents,
  exams,
  examSolutions,
  subjects,
  universities,
} from '../db/schema.ts';
import {
  decodeAndValidatePdfBase64,
  DocumentStorageError,
  MAX_PDF_BYTES,
  sanitizePdfFilename,
  uploadAndLinkExamPdf,
  type DocumentVisibility,
} from '../db/documents.ts';

export const MAX_SYNC_MANIFEST_BYTES = 1 * 1024 * 1024; // 1 MB
export const MAX_SYNC_ITEMS_PER_RUN = 50;
export const MAX_SYNC_REDIRECTS = 3;
const MANIFEST_FETCH_TIMEOUT_MS = 10_000;
const PDF_FETCH_TIMEOUT_MS = 20_000;

const BUILTIN_ALLOWED_EXACT_HOSTS = new Set([
  'raw.githubusercontent.com',
  'github.com',
  'gist.githubusercontent.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'drive.google.com',
  'docs.google.com',
  'drive.usercontent.google.com',
  'storage.googleapis.com',
  'storage.cloud.google.com',
]);

const BUILTIN_ALLOWED_SUFFIXES = [
  '.s3.amazonaws.com',
  '.amazonaws.com',
  '.r2.dev',
  '.blob.core.windows.net',
  '.storage.googleapis.com',
];

const S3_BUCKET_HOST_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\.s3([.-][a-z0-9-]+)?\.amazonaws\.com$/i;

export class ArchiveSyncError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ArchiveSyncError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ArchiveManifestItem {
  slug: string;
  title: string;
  arabicTitle?: string;
  program: 'BAC' | 'BEM' | 'UNIVERSITY';
  year: number;
  sessionLabel: string;
  subject: string;
  branch?: string | null;
  university?: string | null;
  coeff: number;
  durationMinutes: number;
  source: string;
  examPdfUrl?: string | null;
  solutionPdfUrl?: string | null;
  visibility: DocumentVisibility;
  topics?: string[];
}

export interface SyncItemOutcome {
  slug: string;
  title: string;
  status: 'IMPORTED' | 'SKIPPED' | 'VALIDATED' | 'FAILED';
  examCreated: boolean;
  examPdfStatus: 'IMPORTED' | 'SKIPPED' | 'NONE' | 'VALIDATED' | 'FAILED';
  solutionPdfStatus: 'IMPORTED' | 'SKIPPED' | 'NONE' | 'VALIDATED' | 'FAILED';
  message: string;
}

export interface ArchiveSyncResult {
  dryRun: boolean;
  sourceType: 'manifest_url' | 'inline_manifest';
  totalEntries: number;
  createdExams: number;
  importedPdfs: number;
  skippedPdfs: number;
  failedItems: number;
  items: SyncItemOutcome[];
}

const manifestItemSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(3)
    .max(110)
    .regex(/^[a-z0-9][a-z0-9_-]*$/i, 'Slug may only contain letters, digits, hyphens, and underscores.')
    .optional(),
  title: z.string().trim().min(3).max(200),
  arabicTitle: z.string().trim().max(220).optional().default(''),
  program: z.enum(['BAC', 'BEM', 'UNIVERSITY']).default('BAC'),
  year: z.coerce.number().int().min(1995).max(2035),
  sessionLabel: z.string().trim().min(2).max(60).optional().default('Session Principale'),
  subject: z.string().trim().min(2).max(120),
  branch: z.string().trim().max(120).nullable().optional(),
  university: z.string().trim().max(160).nullable().optional(),
  coeff: z.coerce.number().int().min(1).max(12).optional().default(4),
  durationMinutes: z.coerce.number().int().min(30).max(360).optional().default(180),
  source: z.string().trim().min(2).max(160).optional().default('ONEC / Cloud Archive Sync'),
  examPdfUrl: z.string().trim().max(2048).nullable().optional(),
  solutionPdfUrl: z.string().trim().max(2048).nullable().optional(),
  visibility: z.enum(['AUTHENTICATED', 'PUBLIC', 'PRIVATE']).optional().default('AUTHENTICATED'),
  topics: z.array(z.string().trim().min(1).max(80)).max(12).optional(),
});

function getCustomAllowedHosts(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = env.EXAM_ARCHIVE_SYNC_ALLOWED_HOSTS || '';
  const hosts = new Set<string>();
  for (const part of raw.split(',')) {
    const cleaned = part.trim().toLowerCase();
    if (cleaned && /^[a-z0-9.-]+$/.test(cleaned)) {
      hosts.add(cleaned);
    }
  }
  return hosts;
}

export function isAllowedArchiveHost(hostname: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const lower = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!lower || net.isIP(lower) !== 0) {
    return false;
  }

  if (BUILTIN_ALLOWED_EXACT_HOSTS.has(lower)) {
    return true;
  }

  if (getCustomAllowedHosts(env).has(lower)) {
    return true;
  }

  if (S3_BUCKET_HOST_RE.test(lower)) {
    return true;
  }

  for (const suffix of BUILTIN_ALLOWED_SUFFIXES) {
    if (suffix === '.amazonaws.com') continue; // S3 already strictly validated via S3_BUCKET_HOST_RE
    if (lower.endsWith(suffix) && lower.length > suffix.length + 1) {
      return true;
    }
  }

  return false;
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to any private, loopback,
 * link-local, metadata, multicast, or reserved non-public network range.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  const family = net.isIP(ip);
  if (family === 0) return true;

  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  // IPv6
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice('::ffff:'.length);
    if (net.isIP(mapped) === 4) {
      return isPrivateOrReservedIp(mapped);
    }
    return true;
  }
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // fc00::/7 ULA
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
    return true; // fe80::/10 link-local
  }
  if (ip.startsWith('ff')) return true; // multicast
  return false;
}

/**
 * Normalizes common share links from GitHub and Google Drive into direct download URLs
 * and enforces strict HTTPS + host allowlist + no credentials/ports.
 */
export function normalizeAndValidateCloudUrl(
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env
): URL {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new ArchiveSyncError(400, 'INVALID_ARCHIVE_URL', 'Cloud repository URL is missing or too long.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ArchiveSyncError(400, 'INVALID_ARCHIVE_URL', 'Malformed cloud repository URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new ArchiveSyncError(
      400,
      'INSECURE_ARCHIVE_URL',
      'Only HTTPS URLs are permitted for cloud archive sync.'
    );
  }

  if (parsed.username || parsed.password) {
    throw new ArchiveSyncError(
      400,
      'INVALID_ARCHIVE_URL',
      'Cloud repository URLs must not contain embedded credentials.'
    );
  }

  if (parsed.port) {
    throw new ArchiveSyncError(
      400,
      'INVALID_ARCHIVE_URL',
      'Explicit port numbers are not permitted in cloud repository URLs.'
    );
  }

  // Convert GitHub web blob URL -> raw.githubusercontent.com
  if (parsed.hostname.toLowerCase() === 'github.com') {
    const blobMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/);
    if (blobMatch) {
      const [, owner, repo, branch, filePath] = blobMatch;
      parsed = new URL(`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${filePath}`);
    } else {
      throw new ArchiveSyncError(
        400,
        'UNSUPPORTED_GITHUB_URL',
        'Use a raw.githubusercontent.com URL or a direct GitHub /blob/<branch>/<file> URL.'
      );
    }
  }

  // Convert Google Drive share link -> direct download URL
  if (parsed.hostname.toLowerCase() === 'drive.google.com') {
    const fileMatch = parsed.pathname.match(/^\/file\/d\/([a-zA-Z0-9_-]{10,120})(?:\/.*)?$/);
    if (fileMatch) {
      parsed = new URL(`https://drive.google.com/uc?export=download&id=${fileMatch[1]}`);
    } else if (parsed.pathname === '/open' && parsed.searchParams.get('id')) {
      const id = parsed.searchParams.get('id')!.trim();
      if (/^[a-zA-Z0-9_-]{10,120}$/.test(id)) {
        parsed = new URL(`https://drive.google.com/uc?export=download&id=${id}`);
      }
    }
  }

  if (!isAllowedArchiveHost(parsed.hostname, env)) {
    throw new ArchiveSyncError(
      400,
      'DISALLOWED_ARCHIVE_HOST',
      `Host "${parsed.hostname}" is not an allowlisted cloud repository host (GitHub, Google Drive, GCS, S3, R2, or Azure Blob).`
    );
  }

  return parsed;
}

export interface SafeFetchDeps {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  resolveDns?: (hostname: string) => Promise<Array<{ address: string }>>;
}

async function assertPublicDnsResolution(
  hostname: string,
  resolveDns: (hostname: string) => Promise<Array<{ address: string }>>
): Promise<void> {
  let records: Array<{ address: string }>;
  try {
    records = await resolveDns(hostname);
  } catch (err) {
    throw new ArchiveSyncError(
      400,
      'DNS_RESOLUTION_FAILED',
      `Unable to resolve cloud host "${hostname}".`,
      { cause: err }
    );
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new ArchiveSyncError(400, 'DNS_RESOLUTION_FAILED', `No DNS records found for "${hostname}".`);
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new ArchiveSyncError(
        400,
        'SSRF_PRIVATE_IP_BLOCKED',
        `Blocked connection to non-public IP resolved for "${hostname}".`
      );
    }
  }
}

/**
 * Performs an SSRF-hardened HTTPS download with manual redirect validation,
 * DNS private-IP blocking on every hop, hard timeout, and streaming byte cap.
 */
export async function safeFetchCloudBuffer(
  rawUrl: string,
  options: {
    maxBytes: number;
    timeoutMs: number;
    accept: string;
  },
  deps?: SafeFetchDeps
): Promise<{ buffer: Buffer; finalUrl: string; contentType: string }> {
  const env = deps?.env ?? process.env;
  const fetchFn = deps?.fetchImpl ?? fetch;
  const resolveDns =
    deps?.resolveDns ??
    (async (host: string) => {
      const results = await dns.lookup(host, { all: true });
      return results.map((r) => ({ address: r.address }));
    });

  let currentUrl = normalizeAndValidateCloudUrl(rawUrl, env);

  for (let hop = 0; hop <= MAX_SYNC_REDIRECTS; hop += 1) {
    await assertPublicDnsResolution(currentUrl.hostname, resolveDns);

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error(`CLOUD_FETCH_TIMEOUT_${options.timeoutMs}MS`));
    }, options.timeoutMs);
    timer.unref?.();

    let response: Response;
    try {
      response = await fetchFn(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: options.accept,
          'User-Agent': 'FAHAMNI-ArchiveSync/1.0',
        },
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort =
        controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
      throw new ArchiveSyncError(
        isAbort ? 504 : 502,
        isAbort ? 'CLOUD_FETCH_TIMEOUT' : 'CLOUD_FETCH_FAILED',
        isAbort
          ? `Cloud download timed out after ${options.timeoutMs}ms.`
          : `Unable to reach cloud repository host "${currentUrl.hostname}".`,
        { cause: err }
      );
    }

    if (response.status >= 300 && response.status < 400) {
      clearTimeout(timer);
      const location = response.headers.get('location');
      if (!location || hop >= MAX_SYNC_REDIRECTS) {
        throw new ArchiveSyncError(
          400,
          'TOO_MANY_REDIRECTS',
          'Cloud download exceeded allowed redirect limit or returned an empty redirect target.'
        );
      }
      const nextAbsolute = new URL(location, currentUrl).toString();
      currentUrl = normalizeAndValidateCloudUrl(nextAbsolute, env);
      continue;
    }

    if (!response.ok) {
      clearTimeout(timer);
      throw new ArchiveSyncError(
        502,
        'CLOUD_HTTP_ERROR',
        `Cloud repository returned HTTP ${response.status} for ${currentUrl.hostname}.`
      );
    }

    const declaredLength = Number(response.headers.get('content-length') || '0');
    if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
      clearTimeout(timer);
      throw new ArchiveSyncError(
        413,
        'CLOUD_FILE_TOO_LARGE',
        `Remote file exceeds maximum allowed size (${Math.round(options.maxBytes / (1024 * 1024))} MB).`
      );
    }

    const contentType = response.headers.get('content-type') || '';

    try {
      if (!response.body) {
        const ab = await response.arrayBuffer();
        if (ab.byteLength > options.maxBytes) {
          throw new ArchiveSyncError(
            413,
            'CLOUD_FILE_TOO_LARGE',
            `Remote file exceeds maximum allowed size (${Math.round(options.maxBytes / (1024 * 1024))} MB).`
          );
        }
        return { buffer: Buffer.from(ab), finalUrl: currentUrl.toString(), contentType };
      }

      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > options.maxBytes) {
          void reader.cancel().catch(() => {});
          throw new ArchiveSyncError(
            413,
            'CLOUD_FILE_TOO_LARGE',
            `Remote file exceeds maximum allowed size (${Math.round(options.maxBytes / (1024 * 1024))} MB).`
          );
        }
        chunks.push(value);
      }

      return {
        buffer: Buffer.concat(chunks.map((c) => Buffer.from(c))),
        finalUrl: currentUrl.toString(),
        contentType,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new ArchiveSyncError(400, 'TOO_MANY_REDIRECTS', 'Cloud download exceeded redirect limit.');
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function buildDeterministicSlug(program: string, year: number, title: string): string {
  const cleanTitle = title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  const hash = crypto.createHash('sha256').update(`${program}|${year}|${title}`).digest('hex').slice(0, 6);
  return `${program.toLowerCase()}-${year}-${cleanTitle || 'exam'}-${hash}`;
}

/**
 * Parses either a JSON manifest (`{ exams: [...] }` or `[...]`) or a CSV manifest
 * with headers (`slug,title,arabicTitle,program,year,sessionLabel,subject,branch,university,coeff,durationMinutes,source,examPdfUrl,solutionPdfUrl,visibility`).
 */
export function parseArchiveManifest(
  rawText: string,
  formatHint?: 'auto' | 'json' | 'csv'
): ArchiveManifestItem[] {
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    throw new ArchiveSyncError(400, 'EMPTY_MANIFEST', 'Archive manifest content is empty.');
  }

  const detectedFormat =
    formatHint === 'json' || formatHint === 'csv'
      ? formatHint
      : trimmed.startsWith('{') || trimmed.startsWith('[')
        ? 'json'
        : 'csv';

  let rawEntries: unknown[] = [];

  if (detectedFormat === 'json') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new ArchiveSyncError(400, 'INVALID_MANIFEST_JSON', 'Archive manifest is not valid JSON.');
    }

    if (Array.isArray(parsed)) {
      rawEntries = parsed;
    } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { exams?: unknown[] }).exams)) {
      rawEntries = (parsed as { exams: unknown[] }).exams;
    } else {
      throw new ArchiveSyncError(
        400,
        'INVALID_MANIFEST_SHAPE',
        'JSON manifest must be an array of exams or an object with an "exams" array.'
      );
    }
  } else {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    if (lines.length < 2) {
      throw new ArchiveSyncError(
        400,
        'INVALID_MANIFEST_CSV',
        'CSV manifest must include a header row and at least one exam row.'
      );
    }

    const headerMap: Record<string, string> = {
      slug: 'slug',
      title: 'title',
      arabictitle: 'arabicTitle',
      arabic_title: 'arabicTitle',
      program: 'program',
      year: 'year',
      session: 'sessionLabel',
      sessionlabel: 'sessionLabel',
      session_label: 'sessionLabel',
      subject: 'subject',
      branch: 'branch',
      university: 'university',
      coeff: 'coeff',
      durationminutes: 'durationMinutes',
      duration_minutes: 'durationMinutes',
      source: 'source',
      exampdfurl: 'examPdfUrl',
      exam_pdf_url: 'examPdfUrl',
      pdfurl: 'examPdfUrl',
      pdf_url: 'examPdfUrl',
      solutionpdfurl: 'solutionPdfUrl',
      solution_pdf_url: 'solutionPdfUrl',
      visibility: 'visibility',
      topics: 'topics',
    };

    const rawHeaders = parseCsvLine(lines[0]).map((h) => headerMap[h.toLowerCase().replace(/\s+/g, '')] ?? h);
    for (let idx = 1; idx < lines.length; idx += 1) {
      const values = parseCsvLine(lines[idx]);
      const obj: Record<string, unknown> = {};
      rawHeaders.forEach((key, colIdx) => {
        const val = values[colIdx] ?? '';
        if (!val) return;
        if (key === 'topics') {
          obj[key] = val
            .split('|')
            .map((t) => t.trim())
            .filter(Boolean);
        } else {
          obj[key] = val;
        }
      });
      rawEntries.push(obj);
    }
  }

  if (rawEntries.length === 0) {
    throw new ArchiveSyncError(400, 'EMPTY_MANIFEST', 'Archive manifest contains zero exam entries.');
  }

  if (rawEntries.length > MAX_SYNC_ITEMS_PER_RUN) {
    throw new ArchiveSyncError(
      400,
      'MANIFEST_TOO_LARGE',
      `Archive manifest contains ${rawEntries.length} entries; maximum ${MAX_SYNC_ITEMS_PER_RUN} per sync run.`
    );
  }

  const normalized: ArchiveManifestItem[] = [];
  const seenSlugs = new Set<string>();

  for (let i = 0; i < rawEntries.length; i += 1) {
    const parsed = manifestItemSchema.safeParse(rawEntries[i]);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ArchiveSyncError(
        400,
        'INVALID_MANIFEST_ENTRY',
        `Manifest entry #${i + 1} is invalid (${issue?.path.join('.') || 'row'}): ${issue?.message || 'validation failed'}.`
      );
    }

    const d = parsed.data;
    const slug = (d.slug || buildDeterministicSlug(d.program, d.year, d.title)).toLowerCase();
    if (seenSlugs.has(slug)) {
      throw new ArchiveSyncError(
        400,
        'DUPLICATE_MANIFEST_SLUG',
        `Manifest contains duplicate exam slug "${slug}".`
      );
    }
    seenSlugs.add(slug);

    if (!d.examPdfUrl && !d.solutionPdfUrl) {
      throw new ArchiveSyncError(
        400,
        'MISSING_PDF_URL',
        `Manifest entry "${slug}" must specify at least examPdfUrl or solutionPdfUrl.`
      );
    }

    normalized.push({
      slug,
      title: d.title,
      arabicTitle: d.arabicTitle,
      program: d.program,
      year: d.year,
      sessionLabel: d.sessionLabel,
      subject: d.subject,
      branch: d.branch ?? null,
      university: d.university ?? null,
      coeff: d.coeff,
      durationMinutes: d.durationMinutes,
      source: d.source,
      examPdfUrl: d.examPdfUrl || null,
      solutionPdfUrl: d.solutionPdfUrl || null,
      visibility: d.visibility,
      topics: d.topics,
    });
  }

  return normalized;
}

function normalizeLookupKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function redactUrlForAudit(rawUrl?: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Executes an Admin Cloud Archive Sync job from either a hosted JSON/CSV manifest URL
 * or an inline manifest payload, downloading each PDF through SSRF-hardened HTTPS fetch
 * and importing it through FAHAMNI's existing `uploadAndLinkExamPdf` validation & storage pipeline.
 */
export async function syncExamArchiveFromManifest(
  input: {
    actorUid: string;
    manifestUrl?: string | null;
    manifestText?: string | null;
    format?: 'auto' | 'json' | 'csv';
    dryRun?: boolean;
  },
  deps?: SafeFetchDeps
): Promise<ArchiveSyncResult> {
  const dryRun = input.dryRun === true;
  const env = deps?.env ?? process.env;

  let rawManifestText = '';
  let sourceType: 'manifest_url' | 'inline_manifest';

  if (input.manifestUrl && input.manifestUrl.trim()) {
    sourceType = 'manifest_url';
    const fetched = await safeFetchCloudBuffer(
      input.manifestUrl.trim(),
      {
        maxBytes: MAX_SYNC_MANIFEST_BYTES,
        timeoutMs: MANIFEST_FETCH_TIMEOUT_MS,
        accept: 'application/json, text/csv, text/plain, */*',
      },
      deps
    );
    rawManifestText = fetched.buffer.toString('utf8');
  } else if (input.manifestText && input.manifestText.trim()) {
    sourceType = 'inline_manifest';
    if (Buffer.byteLength(input.manifestText, 'utf8') > MAX_SYNC_MANIFEST_BYTES) {
      throw new ArchiveSyncError(413, 'MANIFEST_TOO_LARGE', 'Inline manifest exceeds 1 MB limit.');
    }
    rawManifestText = input.manifestText;
  } else {
    throw new ArchiveSyncError(
      400,
      'MANIFEST_REQUIRED',
      'Provide either a cloud manifestUrl (GitHub / Google Drive / S3 / GCS) or manifestText.'
    );
  }

  const entries = parseArchiveManifest(rawManifestText, input.format ?? 'auto');

  // Pre-validate every PDF URL before performing any DB or network writes
  for (const entry of entries) {
    if (entry.examPdfUrl) {
      normalizeAndValidateCloudUrl(entry.examPdfUrl, env);
    }
    if (entry.solutionPdfUrl) {
      normalizeAndValidateCloudUrl(entry.solutionPdfUrl, env);
    }
  }

  // Load lookup tables for subjects, branches, universities
  const [subjectRows, branchRows, universityRows] = await Promise.all([
    db.select().from(subjects),
    db.select().from(branches),
    db.select().from(universities),
  ]);

  const subjectByKey = new Map<string, number>();
  for (const s of subjectRows) {
    subjectByKey.set(normalizeLookupKey(s.name), s.id);
    subjectByKey.set(normalizeLookupKey(s.code), s.id);
    if (s.arabicName) subjectByKey.set(s.arabicName.trim().toLowerCase(), s.id);
  }
  const fallbackSubjectId = subjectRows[0]?.id ?? null;

  const branchByKey = new Map<string, number>();
  for (const b of branchRows) {
    branchByKey.set(normalizeLookupKey(b.name), b.id);
    branchByKey.set(normalizeLookupKey(b.code), b.id);
  }

  const universityByKey = new Map<string, number>();
  for (const u of universityRows) {
    universityByKey.set(normalizeLookupKey(u.name), u.id);
    universityByKey.set(normalizeLookupKey(u.code), u.id);
  }

  let createdExams = 0;
  let importedPdfs = 0;
  let skippedPdfs = 0;
  let failedItems = 0;
  const items: SyncItemOutcome[] = [];

  for (const entry of entries) {
    const resolvedSubjectId =
      subjectByKey.get(normalizeLookupKey(entry.subject)) ??
      subjectByKey.get(entry.subject.trim().toLowerCase()) ??
      fallbackSubjectId;

    if (!resolvedSubjectId) {
      failedItems += 1;
      items.push({
        slug: entry.slug,
        title: entry.title,
        status: 'FAILED',
        examCreated: false,
        examPdfStatus: entry.examPdfUrl ? 'FAILED' : 'NONE',
        solutionPdfStatus: entry.solutionPdfUrl ? 'FAILED' : 'NONE',
        message: `Subject "${entry.subject}" could not be resolved in catalog.`,
      });
      continue;
    }

    const resolvedBranchId = entry.branch
      ? branchByKey.get(normalizeLookupKey(entry.branch)) ?? null
      : null;
    const resolvedUniversityId = entry.university
      ? universityByKey.get(normalizeLookupKey(entry.university)) ?? null
      : null;

    if (dryRun) {
      const [existingExam] = await db
        .select({ id: exams.id })
        .from(exams)
        .where(eq(exams.slug, entry.slug))
        .limit(1);

      items.push({
        slug: entry.slug,
        title: entry.title,
        status: 'VALIDATED',
        examCreated: !existingExam,
        examPdfStatus: entry.examPdfUrl ? 'VALIDATED' : 'NONE',
        solutionPdfStatus: entry.solutionPdfUrl ? 'VALIDATED' : 'NONE',
        message: existingExam
          ? 'Ready to attach/update PDFs on existing exam.'
          : 'Ready to create exam and import PDFs.',
      });
      continue;
    }

    try {
      // 1. Download & pre-validate all remote PDFs BEFORE inserting a new exam row
      //    so failed fetches or malicious/spoofed PDFs leave zero orphan exam records.
      const downloadAndPrevalidate = async (
        pdfUrl: string
      ): Promise<{ base64: string; sha256: string }> => {
        const downloaded = await safeFetchCloudBuffer(
          pdfUrl,
          {
            maxBytes: MAX_PDF_BYTES,
            timeoutMs: PDF_FETCH_TIMEOUT_MS,
            accept: 'application/pdf, application/octet-stream, */*',
          },
          deps
        );
        const base64 = downloaded.buffer.toString('base64');
        const validated = decodeAndValidatePdfBase64(base64);
        return { base64, sha256: validated.sha256Checksum };
      };

      const downloadedExamPdf = entry.examPdfUrl
        ? await downloadAndPrevalidate(entry.examPdfUrl)
        : null;
      const downloadedSolutionPdf = entry.solutionPdfUrl
        ? await downloadAndPrevalidate(entry.solutionPdfUrl)
        : null;

      // 2. Find or create the exam record cleanly by slug
      let [examRow] = await db
        .select()
        .from(exams)
        .where(eq(exams.slug, entry.slug))
        .limit(1);

      let examCreated = false;
      if (!examRow) {
        const [inserted] = await db
          .insert(exams)
          .values({
            slug: entry.slug,
            title: entry.title,
            arabicTitle: entry.arabicTitle ?? '',
            program: entry.program,
            year: entry.year,
            sessionLabel: entry.sessionLabel,
            subjectId: resolvedSubjectId,
            branchId: resolvedBranchId,
            universityId: resolvedUniversityId,
            coeff: entry.coeff,
            durationMinutes: entry.durationMinutes,
            source: entry.source,
            verificationStatus: 'VERIFIED',
            publicationStatus: 'PUBLISHED',
            topicsJson: entry.topics?.length ? entry.topics : [entry.program, String(entry.year)],
          })
          .returning();

        examRow = inserted;
        examCreated = true;
        createdExams += 1;

        await db
          .insert(examSolutions)
          .values({
            examId: examRow.id,
            solutionType: 'OFFICIAL_MINISTRY',
            isOfficial: true,
            verificationStatus: 'VERIFIED',
            summaryText: `Barème officiel pour ${examRow.title}.`,
            createdByUid: input.actorUid,
          })
          .onConflictDoNothing({
            target: [examSolutions.examId, examSolutions.isOfficial],
          });
      }

      // 3. Persist validated PDFs through uploadAndLinkExamPdf with SHA-256 deduplication
      const persistValidatedPdf = async (
        payload: { base64: string; sha256: string },
        target: 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION'
      ): Promise<'IMPORTED' | 'SKIPPED'> => {
        let existingDocId: number | null = null;
        if (target === 'ORIGINAL_EXAM') {
          existingDocId = examRow.originalDocumentId ?? null;
        } else {
          const [sol] = await db
            .select({ solutionDocumentId: examSolutions.solutionDocumentId })
            .from(examSolutions)
            .where(and(eq(examSolutions.examId, examRow.id), eq(examSolutions.isOfficial, true)))
            .limit(1);
          existingDocId = sol?.solutionDocumentId ?? null;
        }

        if (existingDocId) {
          const [existingDoc] = await db
            .select({ sha256Checksum: documents.sha256Checksum })
            .from(documents)
            .where(eq(documents.id, existingDocId))
            .limit(1);
          if (existingDoc && existingDoc.sha256Checksum === payload.sha256) {
            return 'SKIPPED';
          }
        }

        const filename = sanitizePdfFilename(
          `${entry.slug}-${target === 'ORIGINAL_EXAM' ? 'sujet' : 'corrige'}.pdf`
        );
        const { idempotentReplay } = await uploadAndLinkExamPdf({
          examId: examRow.id,
          target,
          fileBase64: payload.base64,
          originalFilename: filename,
          actorUid: input.actorUid,
          visibility: entry.visibility,
          idempotencyKey: `sync:${entry.slug}:${target}:${payload.sha256.slice(0, 24)}`,
        });

        return idempotentReplay ? 'SKIPPED' : 'IMPORTED';
      };

      let examPdfStatus: SyncItemOutcome['examPdfStatus'] = 'NONE';
      let solutionPdfStatus: SyncItemOutcome['solutionPdfStatus'] = 'NONE';

      if (downloadedExamPdf) {
        examPdfStatus = await persistValidatedPdf(downloadedExamPdf, 'ORIGINAL_EXAM');
        if (examPdfStatus === 'IMPORTED') importedPdfs += 1;
        else skippedPdfs += 1;
      }

      if (downloadedSolutionPdf) {
        solutionPdfStatus = await persistValidatedPdf(downloadedSolutionPdf, 'OFFICIAL_SOLUTION');
        if (solutionPdfStatus === 'IMPORTED') importedPdfs += 1;
        else skippedPdfs += 1;
      }

      const anyImported = examPdfStatus === 'IMPORTED' || solutionPdfStatus === 'IMPORTED' || examCreated;
      items.push({
        slug: entry.slug,
        title: entry.title,
        status: anyImported ? 'IMPORTED' : 'SKIPPED',
        examCreated,
        examPdfStatus,
        solutionPdfStatus,
        message: anyImported
          ? 'Validated and imported through FAHAMNI PDF security pipeline.'
          : 'Unchanged PDF already linked (skipped).',
      });
    } catch (err) {
      failedItems += 1;
      const reason =
        err instanceof DocumentStorageError || err instanceof ArchiveSyncError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unexpected sync error.';
      items.push({
        slug: entry.slug,
        title: entry.title,
        status: 'FAILED',
        examCreated: false,
        examPdfStatus: entry.examPdfUrl ? 'FAILED' : 'NONE',
        solutionPdfStatus: entry.solutionPdfUrl ? 'FAILED' : 'NONE',
        message: reason,
      });
    }
  }

  await db
    .insert(auditLogs)
    .values({
      actorUid: input.actorUid,
      action: 'ADMIN_EXAM_ARCHIVE_SYNCED',
      entityType: 'exam_archive_sync',
      entityId: sourceType,
      metadata: {
        dryRun,
        sourceType,
        manifestOriginPath: redactUrlForAudit(input.manifestUrl),
        totalEntries: entries.length,
        createdExams,
        importedPdfs,
        skippedPdfs,
        failedItems,
      },
    })
    .catch(() => {});

  return {
    dryRun,
    sourceType,
    totalEntries: entries.length,
    createdExams,
    importedPdfs,
    skippedPdfs,
    failedItems,
    items,
  };
}
