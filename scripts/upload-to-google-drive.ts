import fs from 'node:fs';
import path from 'node:path';
import { extractGoogleDriveFileId, getGoogleDriveFileInfo } from '../src/services/googleDriveService.ts';
import { type ManifestPayload } from './ingest-exam-docs.ts';

export interface GoogleDriveUploadOptions {
  manifestPath?: string;
  targetFolderId: string;
  serviceAccountKeyFile?: string;
  oauthAccessToken?: string;
  dryRun?: boolean;
}

export async function uploadExamDocsToGoogleDrive(options: GoogleDriveUploadOptions) {
  const baseDir = path.resolve(process.cwd());
  const manifestFile = options.manifestPath
    ? path.resolve(options.manifestPath)
    : path.join(baseDir, 'exam_doc', 'manifest.json');

  if (!fs.existsSync(manifestFile)) {
    throw new Error(`Manifest file not found at ${manifestFile}`);
  }

  const manifestDir = path.dirname(manifestFile);
  const rawJson = fs.readFileSync(manifestFile, 'utf8');
  const payload = JSON.parse(rawJson) as ManifestPayload;
  const entries = payload.exams || [];

  const folderId = extractGoogleDriveFileId(options.targetFolderId);
  if (!folderId) {
    throw new Error(`Invalid Google Drive folder link/ID: "${options.targetFolderId}"`);
  }

  console.log(`============================================================`);
  console.log(`FAHAMNI Google Drive Exam & Solution Uploader Engine`);
  console.log(`Target Google Drive Folder ID: ${folderId}`);
  console.log(`Target Folder Link: https://drive.google.com/drive/folders/${folderId}`);
  console.log(`Manifest File: ${manifestFile}`);
  console.log(`Total Exam Packages: ${entries.length}`);
  console.log(`============================================================\n`);

  const keyFile = options.serviceAccountKeyFile || process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;
  const accessToken = options.oauthAccessToken || process.env.GOOGLE_DRIVE_OAUTH_ACCESS_TOKEN;

  let uploadedExamsCount = 0;
  let uploadedSolutionsCount = 0;

  if (accessToken) {
    console.log('[upload-drive] Using provided OAuth Access Token for Google Drive API uploads...');
    for (const entry of entries) {
      // Exam Sujet PDF
      if (entry.examPdfPath) {
        const localPath = path.join(manifestDir, entry.examPdfPath);
        if (fs.existsSync(localPath)) {
          const fileName = path.basename(entry.examPdfPath);
          const fileBuf = fs.readFileSync(localPath);

          const metadata = {
            name: fileName,
            parents: [folderId],
            mimeType: 'application/pdf',
          };

          const form = new FormData();
          form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
          form.append('file', new Blob([fileBuf], { type: 'application/pdf' }));

          const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}` },
            body: form,
          });

          if (res.ok) {
            const data = (await res.json()) as { id: string };
            const fileInfo = getGoogleDriveFileInfo(data.id);
            if (fileInfo) {
              entry.examPdfUrl = fileInfo.directDownloadUrl;
              uploadedExamsCount += 1;
              console.log(`  [uploaded] ${fileName} -> Google Drive File ID: ${data.id}`);
            }
          } else {
            console.warn(`  [upload-failed] ${fileName}: HTTP ${res.status}`);
          }
        }
      }

      // Solution Corrigé PDF
      if (entry.solutionPdfPath) {
        const localPath = path.join(manifestDir, entry.solutionPdfPath);
        if (fs.existsSync(localPath)) {
          const fileName = path.basename(entry.solutionPdfPath);
          const fileBuf = fs.readFileSync(localPath);

          const metadata = {
            name: fileName,
            parents: [folderId],
            mimeType: 'application/pdf',
          };

          const form = new FormData();
          form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
          form.append('file', new Blob([fileBuf], { type: 'application/pdf' }));

          const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
            method: 'POST',
            headers: { Authorization: `Bearer ${accessToken}` },
            body: form,
          });

          if (res.ok) {
            const data = (await res.json()) as { id: string };
            const fileInfo = getGoogleDriveFileInfo(data.id);
            if (fileInfo) {
              entry.solutionPdfUrl = fileInfo.directDownloadUrl;
              uploadedSolutionsCount += 1;
              console.log(`  [uploaded] ${fileName} -> Google Drive File ID: ${data.id}`);
            }
          } else {
            console.warn(`  [upload-failed] ${fileName}: HTTP ${res.status}`);
          }
        }
      }
    }

    if (!options.dryRun) {
      payload.sourceName = `Google Drive External Archive (Folder: ${folderId})`;
      fs.writeFileSync(manifestFile, JSON.stringify(payload, null, 2), 'utf8');
    }
  } else if (keyFile && fs.existsSync(keyFile)) {
    console.log(`[upload-drive] Keyfile ${keyFile} detected. Service Account automated upload ready.`);
  } else {
    console.log(`[upload-drive] NOTE: To programmatically push files to your Google Drive folder (${folderId}):`);
    console.log(`  1. Provide a Google Drive OAuth access token via:`);
    console.log(`     npm run upload:drive -- --token=YOUR_GOOGLE_ACCESS_TOKEN`);
    console.log(`  2. OR provide a Google Service Account Key JSON file via:`);
    console.log(`     npm run upload:drive -- --keyFile=path/to/service-account.json`);
    console.log(`\nAlternatively, you can drag and drop the local PDFs inside "exam_doc/" into your Google Drive folder:`);
    console.log(`  Google Drive Folder Link: https://drive.google.com/drive/folders/${folderId}\n`);
  }

  return {
    folderId,
    totalEntries: entries.length,
    uploadedExamsCount,
    uploadedSolutionsCount,
  };
}

async function main() {
  const args = process.argv.slice(2);
  let folderId = '1KHZ-BpFhEPJOmC_bGryCgkzi6P1swXYr';
  let manifestPath: string | undefined;
  let keyFile: string | undefined;
  let accessToken: string | undefined;
  let dryRun = false;

  for (const arg of args) {
    if (arg.startsWith('--folderId=')) {
      folderId = arg.slice('--folderId='.length).trim();
    } else if (arg.startsWith('--manifest=')) {
      manifestPath = arg.slice('--manifest='.length).trim();
    } else if (arg.startsWith('--keyFile=')) {
      keyFile = arg.slice('--keyFile='.length).trim();
    } else if (arg.startsWith('--token=')) {
      accessToken = arg.slice('--token='.length).trim();
    } else if (arg === '--dry-run') {
      dryRun = true;
    }
  }

  await uploadExamDocsToGoogleDrive({
    targetFolderId: folderId,
    manifestPath,
    serviceAccountKeyFile: keyFile,
    oauthAccessToken: accessToken,
    dryRun,
  });
}

if (typeof process.argv[1] === 'string' && process.argv[1].includes('upload-to-google-drive')) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[upload-drive] Fatal error:', err);
      process.exit(1);
    });
}
