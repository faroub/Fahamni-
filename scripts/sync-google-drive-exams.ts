import fs from 'node:fs';
import path from 'node:path';
import {
  extractGoogleDriveFileId,
  fetchGoogleDrivePdfBuffer,
  getGoogleDriveFileInfo,
} from '../src/services/googleDriveService.ts';
import { ingestExamDocumentsFromManifest, type ManifestPayload } from './ingest-exam-docs.ts';

export interface GoogleDriveExamSyncOptions {
  manifestPath?: string;
  folderId?: string;
  downloadLocalPdfCache?: boolean;
  dryRun?: boolean;
}

export async function syncGoogleDriveExamsAndSolutions(options?: GoogleDriveExamSyncOptions) {
  const baseDir = path.resolve(process.cwd());
  const possiblePaths = [
    options?.manifestPath,
    path.join(baseDir, 'exam_doc', 'manifest.json'),
  ].filter(Boolean) as string[];

  let manifestFile = '';
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      manifestFile = p;
      break;
    }
  }

  if (!manifestFile) {
    throw new Error(
      `Manifest file not found. Checked:\n${possiblePaths.map((p) => ` - ${p}`).join('\n')}`
    );
  }

  const manifestDir = path.dirname(manifestFile);
  const rawJson = fs.readFileSync(manifestFile, 'utf8');
  const payload = JSON.parse(rawJson) as ManifestPayload;

  const entries = payload.exams || [];
  console.log(`[sync-drive] Loaded manifest with ${entries.length} exam entries from: ${manifestFile}`);

  let gdriveCount = 0;
  let downloadedCount = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const examDriveInfo = getGoogleDriveFileInfo(entry.examPdfUrl || '');
    const solutionDriveInfo = getGoogleDriveFileInfo(entry.solutionPdfUrl || '');

    if (examDriveInfo) {
      gdriveCount += 1;
      entry.examPdfUrl = examDriveInfo.directDownloadUrl;

      if (options?.downloadLocalPdfCache && entry.examPdfPath) {
        const localPath = path.join(manifestDir, entry.examPdfPath);
        if (!fs.existsSync(localPath)) {
          try {
            console.log(`[sync-drive] Downloading Google Drive PDF [${examDriveInfo.fileId}] -> ${entry.examPdfPath}...`);
            const fetched = await fetchGoogleDrivePdfBuffer(examDriveInfo.fileId);
            fs.mkdirSync(path.dirname(localPath), { recursive: true });
            fs.writeFileSync(localPath, fetched.buffer);
            downloadedCount += 1;
          } catch (downloadErr) {
            console.warn(`[sync-drive] Could not cache Google Drive PDF ${examDriveInfo.fileId}:`, downloadErr);
          }
        }
      }
    }

    if (solutionDriveInfo) {
      gdriveCount += 1;
      entry.solutionPdfUrl = solutionDriveInfo.directDownloadUrl;

      if (options?.downloadLocalPdfCache && entry.solutionPdfPath) {
        const localPath = path.join(manifestDir, entry.solutionPdfPath);
        if (!fs.existsSync(localPath)) {
          try {
            console.log(`[sync-drive] Downloading Google Drive Solution PDF [${solutionDriveInfo.fileId}] -> ${entry.solutionPdfPath}...`);
            const fetched = await fetchGoogleDrivePdfBuffer(solutionDriveInfo.fileId);
            fs.mkdirSync(path.dirname(localPath), { recursive: true });
            fs.writeFileSync(localPath, fetched.buffer);
            downloadedCount += 1;
          } catch (downloadErr) {
            console.warn(`[sync-drive] Could not cache Google Drive Solution PDF ${solutionDriveInfo.fileId}:`, downloadErr);
          }
        }
      }
    }
  }

  // Write updated manifest back to disk
  if (!options?.dryRun) {
    fs.writeFileSync(manifestFile, JSON.stringify(payload, null, 2), 'utf8');
  }

  console.log(`[sync-drive] Resolved ${gdriveCount} Google Drive PDF links (${downloadedCount} cached locally).`);

  // Execute database ingestion
  const outcome = await ingestExamDocumentsFromManifest({
    manifestPath: manifestFile,
    dryRun: options?.dryRun,
  });

  return {
    manifestFile,
    totalEntries: entries.length,
    googleDriveLinksResolved: gdriveCount,
    localPdfsCached: downloadedCount,
    dbExamsProcessed: outcome.processedExams,
    examPdfsLinked: outcome.examPdfsLinked,
    solutionPdfsLinked: outcome.solutionPdfsLinked,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const cachePdfs = args.includes('--cache-local') || args.includes('--download');

  let manifestPath: string | undefined;
  let folderId: string | undefined;

  for (const arg of args) {
    if (arg.startsWith('--manifest=')) {
      manifestPath = arg.slice('--manifest='.length);
    } else if (arg.startsWith('--folderId=')) {
      folderId = extractGoogleDriveFileId(arg.slice('--folderId='.length)) || undefined;
    }
  }

  console.log(`============================================================`);
  console.log(`FAHAMNI Google Drive External Exam Documents Sync Tool`);
  console.log(`Manifest Path: ${manifestPath || 'exam_doc/manifest.json'}`);
  console.log(`Google Drive Folder ID: ${folderId || 'None specified'}`);
  console.log(`Cache Local PDFs: ${cachePdfs}`);
  console.log(`Dry Run: ${dryRun}`);
  console.log(`============================================================\n`);

  const outcome = await syncGoogleDriveExamsAndSolutions({
    manifestPath,
    folderId,
    downloadLocalPdfCache: cachePdfs,
    dryRun,
  });

  console.log(`\n============================================================`);
  console.log(`[sync-drive] GOOGLE DRIVE SYNC & INGESTION COMPLETE:`);
  console.log(`  - Manifest File: ${outcome.manifestFile}`);
  console.log(`  - Manifest entries evaluated: ${outcome.totalEntries}`);
  console.log(`  - Google Drive links resolved: ${outcome.googleDriveLinksResolved}`);
  console.log(`  - Local PDFs cached:           ${outcome.localPdfsCached}`);
  console.log(`  - DB Exams linked:             ${outcome.dbExamsProcessed}`);
  console.log(`  - Exam Sujet PDFs linked:      ${outcome.examPdfsLinked}`);
  console.log(`  - Solution Corrigé PDFs linked: ${outcome.solutionPdfsLinked}`);
  console.log(`============================================================\n`);
}

if (typeof process.argv[1] === 'string' && process.argv[1].includes('sync-google-drive-exams')) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[sync-drive] Fatal error:', err);
      process.exit(1);
    });
}
