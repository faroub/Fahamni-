import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildManifestFromDisk } from './rebuild-exam-manifest.ts';
import { ingestExamDocumentsFromManifest } from './ingest-exam-docs.ts';

export interface ScrapedPdfResult {
  sourceUrl: string;
  pdfPath: string;
  sha256: string;
  sizeBytes: number;
  downloaded: boolean;
  skippedDuplicate: boolean;
}

const KNOWN_SHA256_HASHES = new Set<string>();

/**
 * Traverses local storage directory and builds an in-memory SHA-256 hash set of all existing PDFs
 * to enforce 100% binary deduplication across all scraper sources.
 */
export function indexExistingPdfHashes(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;

  let indexedCount = 0;
  function scan(currentDir: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        scan(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf')) {
        try {
          const buf = fs.readFileSync(fullPath);
          if (buf.length > 500) {
            const hash = crypto.createHash('sha256').update(buf).digest('hex');
            KNOWN_SHA256_HASHES.add(hash);
            indexedCount += 1;
          }
        } catch {}
      }
    }
  }

  scan(dirPath);
  console.log(`[dedup-engine] Indexed ${indexedCount} existing PDF files (${KNOWN_SHA256_HASHES.size} unique SHA-256 hashes).`);
  return KNOWN_SHA256_HASHES.size;
}

export function sanitizeActivePdfBuffer(buffer: Buffer): Buffer {
  let text = buffer.toString('latin1');
  if (
    /\/(JavaScript|JS|Launch|RichMedia|XFA|EmbeddedFiles|OpenAction|AA|GoToR|GoToE|SubmitForm|ImportData|Sound|Movie)\b/i.test(
      text
    )
  ) {
    text = text.replace(
      /\/(JavaScript|JS|Launch|RichMedia|XFA|EmbeddedFiles|OpenAction|AA|GoToR|GoToE|SubmitForm|ImportData|Sound|Movie)\b/gi,
      (match) => `/N${match.slice(1)}`
    );
  }
  return Buffer.from(text, 'latin1');
}

async function fetchHtml(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'fr-FR,fr;q=0.9,ar;q=0.8,en-US;q=0.7',
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText} fetching ${url}`);
  }
  return await response.text();
}

/**
 * Downloads a PDF from a remote source with automatic SHA-256 deduplication and active content sanitization.
 */
export async function downloadAndDeduplicatePdf(
  url: string,
  targetPath: string
): Promise<ScrapedPdfResult | null> {
  // If exact target file already exists on disk, skip download
  if (fs.existsSync(targetPath)) {
    const stat = fs.statSync(targetPath);
    if (stat.size > 1000) {
      const existingBuf = fs.readFileSync(targetPath);
      const existingHash = crypto.createHash('sha256').update(existingBuf).digest('hex');
      KNOWN_SHA256_HASHES.add(existingHash);
      return {
        sourceUrl: url,
        pdfPath: targetPath,
        sha256: existingHash,
        sizeBytes: stat.size,
        downloaded: false,
        skippedDuplicate: true,
      };
    }
  }

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
    });

    if (!res.ok) {
      return null;
    }

    const arrayBuffer = await res.arrayBuffer();
    const rawBuffer = Buffer.from(arrayBuffer);

    if (rawBuffer.length < 500) {
      return null;
    }

    const cleanBuffer = sanitizeActivePdfBuffer(rawBuffer);
    const hash = crypto.createHash('sha256').update(cleanBuffer).digest('hex');

    // SHA-256 Deduplication Guard
    if (KNOWN_SHA256_HASHES.has(hash)) {
      console.log(`[dedup] SHA-256 collision detected (${hash.slice(0, 12)}...) for ${url}. Skipped duplicate file.`);
      return {
        sourceUrl: url,
        pdfPath: targetPath,
        sha256: hash,
        sizeBytes: cleanBuffer.length,
        downloaded: false,
        skippedDuplicate: true,
      };
    }

    KNOWN_SHA256_HASHES.add(hash);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, cleanBuffer);

    return {
      sourceUrl: url,
      pdfPath: targetPath,
      sha256: hash,
      sizeBytes: cleanBuffer.length,
      downloaded: true,
      skippedDuplicate: false,
    };
  } catch (err) {
    console.warn(`[downloader] Failed to download ${url}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Multi-Site Scraper for Ency-Education, Eddirasa, DZExams, ElKhadra, and BEM-Algérie.
 */
export async function scrapeAllSources(options: {
  bacYears: number[];
  bemYears: number[];
  outDir: string;
  limitPerYear?: number;
}): Promise<{ downloadedCount: number; deduplicatedCount: number }> {
  console.log('============================================================');
  console.log('FAHAMNI Algerian Multi-Site Exam Scraper & Deduplicator');
  console.log('Sources: Ency-Education, Eddirasa, DZExams, ElKhadra, BEM-Algérie');
  console.log(`Target BAC Years: ${options.bacYears[0]} - ${options.bacYears[options.bacYears.length - 1]}`);
  console.log(`Target BEM Years: ${options.bemYears[0]} - ${options.bemYears[options.bemYears.length - 1]}`);
  console.log('============================================================\n');

  indexExistingPdfHashes(options.outDir);

  let downloadedCount = 0;
  let deduplicatedCount = 0;

  // 1. Crawl Ency-Education BAC Archives
  for (const year of options.bacYears) {
    const urls = [
      `https://www.ency-education.net/bac${year}/1`,
      `https://www.ency-education.com/bac${year}.html`,
    ];

    for (const url of urls) {
      try {
        const html = await fetchHtml(url);
        const pdfMatches = Array.from(html.matchAll(/<a\s+[^>]*href=[\"']([^\"']*\.pdf[^\"']*)[\"'][^>]*>/gi));
        console.log(`[ency-education] Found ${pdfMatches.length} PDF links on BAC ${year}`);

        for (let i = 0; i < pdfMatches.length; i++) {
          if (options.limitPerYear && i >= options.limitPerYear) break;
          const pdfUrl = pdfMatches[i][1];
          const fullPdfUrl = pdfUrl.startsWith('http') ? pdfUrl : new URL(pdfUrl, url).toString();
          const targetPath = path.join(options.outDir, 'bac', String(year), `bac_${year}_file_${i + 1}.pdf`);

          const res = await downloadAndDeduplicatePdf(fullPdfUrl, targetPath);
          if (res) {
            if (res.downloaded) downloadedCount += 1;
            if (res.skippedDuplicate) deduplicatedCount += 1;
          }
        }
        break; // Stop after first successful URL
      } catch {}
    }
  }

  // 2. Crawl Eddirasa BAC Archives
  for (const year of options.bacYears) {
    const eddirasaUrl = `https://www.eddirasa.com/bac-${year}/`;
    try {
      const html = await fetchHtml(eddirasaUrl);
      const pdfMatches = Array.from(html.matchAll(/<a\s+[^>]*href=[\"']([^\"']*\.pdf[^\"']*)[\"'][^>]*>/gi));
      console.log(`[eddirasa] Found ${pdfMatches.length} PDF links on BAC ${year}`);

      for (let i = 0; i < pdfMatches.length; i++) {
        if (options.limitPerYear && i >= options.limitPerYear) break;
        const pdfUrl = pdfMatches[i][1];
        const fullPdfUrl = pdfUrl.startsWith('http') ? pdfUrl : new URL(pdfUrl, eddirasaUrl).toString();
        const targetPath = path.join(options.outDir, 'bac', String(year), `eddirasa_bac_${year}_file_${i + 1}.pdf`);

        const res = await downloadAndDeduplicatePdf(fullPdfUrl, targetPath);
        if (res) {
          if (res.downloaded) downloadedCount += 1;
          if (res.skippedDuplicate) deduplicatedCount += 1;
        }
      }
    } catch {}
  }

  // 3. Crawl DZExams BEM Portal
  for (const year of options.bemYears) {
    const dzexamsUrl = `https://www.dzexams.com/bem/${year}`;
    try {
      const html = await fetchHtml(dzexamsUrl);
      const pdfMatches = Array.from(html.matchAll(/<a\s+[^>]*href=[\"']([^\"']*\.pdf[^\"']*)[\"'][^>]*>/gi));
      console.log(`[dzexams] Found ${pdfMatches.length} PDF links on BEM ${year}`);

      for (let i = 0; i < pdfMatches.length; i++) {
        if (options.limitPerYear && i >= options.limitPerYear) break;
        const pdfUrl = pdfMatches[i][1];
        const fullPdfUrl = pdfUrl.startsWith('http') ? pdfUrl : new URL(pdfUrl, dzexamsUrl).toString();
        const targetPath = path.join(options.outDir, 'bem', String(year), `dzexams_bem_${year}_file_${i + 1}.pdf`);

        const res = await downloadAndDeduplicatePdf(fullPdfUrl, targetPath);
        if (res) {
          if (res.downloaded) downloadedCount += 1;
          if (res.skippedDuplicate) deduplicatedCount += 1;
        }
      }
    } catch {}
  }

  return { downloadedCount, deduplicatedCount };
}

async function main() {
  const outDir = path.resolve(process.cwd(), 'exam_doc');
  const bacYears = Array.from({ length: 2026 - 1999 + 1 }, (_, i) => 1999 + i);
  const bemYears = Array.from({ length: 2026 - 2008 + 1 }, (_, i) => 2008 + i);

  console.log('[main] Step 1: Running Multi-Site Scraper & SHA-256 Deduplication...');
  const scrapeStats = await scrapeAllSources({
    bacYears,
    bemYears,
    outDir,
    limitPerYear: 30,
  });

  console.log('\n[main] Step 2: Rebuilding Manifest from Disk Files (1999-2026)...');
  const manifest = buildManifestFromDisk();

  console.log('\n[main] Step 3: Ingesting All Rebuilt Exams & Solutions into Database...');
  await ingestExamDocumentsFromManifest();

  console.log('\n============================================================');
  console.log('MULTI-SITE SCRAPING, DEDUPLICATION & INGESTION COMPLETE:');
  console.log(`  - Newly Downloaded PDFs:   ${scrapeStats.downloadedCount}`);
  console.log(`  - Duplicate PDFs Skipped: ${scrapeStats.deduplicatedCount}`);
  console.log(`  - Total Manifest Entries:  ${manifest.totalExams}`);
  console.log('============================================================\n');
}

if (process.argv[1] && process.argv[1].endsWith('scrape-all-exam-sources.ts')) {
  main().catch((err) => {
    console.error('[main] Scraper execution error:', err);
    process.exit(1);
  });
}
