import crypto from 'node:crypto';

const GOOGLE_DRIVE_FILE_ID_REGEX = /^[a-zA-Z0-9_-]{10,120}$/;

export interface GoogleDriveFileInfo {
  fileId: string;
  directDownloadUrl: string;
  previewUrl: string;
  openUrl: string;
}

export function extractGoogleDriveFileId(input: string): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();

  // Raw file ID
  if (GOOGLE_DRIVE_FILE_ID_REGEX.test(trimmed) && !trimmed.includes('/')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase();

    if (
      host === 'drive.google.com' ||
      host === 'docs.google.com' ||
      host === 'drive.usercontent.google.com'
    ) {
      // /file/d/FILE_ID/view or /file/d/FILE_ID/edit
      const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]{10,120})/i);
      if (fileMatch) {
        return fileMatch[1];
      }

      // /folders/FOLDER_ID or /drive/u/0/folders/FOLDER_ID
      const folderMatch = parsed.pathname.match(/\/folders\/([a-zA-Z0-9_-]{10,120})/i);
      if (folderMatch) {
        return folderMatch[1];
      }

      // /uc?id=FILE_ID or /uc?export=download&id=FILE_ID
      const queryId = parsed.searchParams.get('id');
      if (queryId && GOOGLE_DRIVE_FILE_ID_REGEX.test(queryId.trim())) {
        return queryId.trim();
      }

      // /open?id=FILE_ID
      if (parsed.pathname === '/open' && queryId && GOOGLE_DRIVE_FILE_ID_REGEX.test(queryId.trim())) {
        return queryId.trim();
      }
    }
  } catch {
    // Non-URL input string fallback
  }

  return null;
}

export function buildGoogleDriveDirectDownloadUrl(fileIdOrUrl: string): string {
  const fileId = extractGoogleDriveFileId(fileIdOrUrl);
  if (!fileId) {
    return fileIdOrUrl;
  }
  return `https://drive.google.com/uc?export=download&id=${fileId}&confirm=t`;
}

export function buildGoogleDriveViewUrl(fileIdOrUrl: string): string {
  const fileId = extractGoogleDriveFileId(fileIdOrUrl);
  if (!fileId) {
    return fileIdOrUrl;
  }
  return `https://drive.google.com/file/d/${fileId}/preview`;
}

export function getGoogleDriveFileInfo(fileIdOrUrl: string): GoogleDriveFileInfo | null {
  const fileId = extractGoogleDriveFileId(fileIdOrUrl);
  if (!fileId) return null;

  return {
    fileId,
    directDownloadUrl: `https://drive.google.com/uc?export=download&id=${fileId}&confirm=t`,
    previewUrl: `https://drive.google.com/file/d/${fileId}/preview`,
    openUrl: `https://drive.google.com/open?id=${fileId}`,
  };
}

export async function fetchGoogleDrivePdfBuffer(
  fileIdOrUrl: string,
  options?: { timeoutMs?: number; maxRetries?: number }
): Promise<{ buffer: Buffer; fileId: string; downloadUrl: string }> {
  const info = getGoogleDriveFileInfo(fileIdOrUrl);
  if (!info) {
    throw new Error(`Invalid Google Drive file ID or URL: "${fileIdOrUrl}"`);
  }

  const timeoutMs = options?.timeoutMs ?? 25_000;
  const maxRetries = options?.maxRetries ?? 3;

  let attempt = 0;
  while (true) {
    attempt += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(info.directDownloadUrl, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          Accept: 'application/pdf,*/*',
        },
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText} fetching Google Drive file ${info.fileId}`);
      }

      // Check if Google Drive returned HTML confirmation page for large files
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const arrayBuffer = await res.arrayBuffer();
      let buffer = Buffer.from(arrayBuffer);

      if (contentType.includes('text/html') || buffer.subarray(0, 100).toString('utf8').includes('<!DOCTYPE html>')) {
        const html = buffer.toString('utf8');
        // Extract confirm token from large file warning form
        const confirmMatch = html.match(/confirm=([a-zA-Z0-9_-]+)/i) || html.match(/name="confirm"\s+value="([a-zA-Z0-9_-]+)"/i);
        const confirmToken = confirmMatch ? confirmMatch[1] : 't';
        const confirmUrl = `https://drive.google.com/uc?export=download&id=${info.fileId}&confirm=${confirmToken}`;

        const confirmRes = await fetch(confirmUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          },
        });

        if (!confirmRes.ok) {
          throw new Error(`HTTP ${confirmRes.status} confirming Google Drive download for ${info.fileId}`);
        }

        buffer = Buffer.from(await confirmRes.arrayBuffer());
      }

      if (buffer.length < 500) {
        throw new Error(`Downloaded Google Drive buffer too small (${buffer.length} bytes) for ${info.fileId}`);
      }

      const headerSample = buffer.subarray(0, 8).toString('ascii');
      if (!headerSample.startsWith('%PDF-')) {
        throw new Error(`Google Drive file ${info.fileId} is not a valid PDF document (Header: ${headerSample})`);
      }

      return {
        buffer,
        fileId: info.fileId,
        downloadUrl: info.directDownloadUrl,
      };
    } catch (err) {
      clearTimeout(timer);
      if (attempt >= maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}
