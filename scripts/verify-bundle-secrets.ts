import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const PUBLIC_FIREBASE_WEB_API_KEY = (() => {
  try {
    const raw = fs.readFileSync(
      path.resolve(process.cwd(), 'firebase-applet-config.json'),
      'utf8'
    );
    const parsed = JSON.parse(raw) as { apiKey?: unknown };
    return typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
  } catch {
    return '';
  }
})();

const SERVER_ONLY_ENV_NAMES = [
  'GEMINI_API_KEY',
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'NEON_DATABASE_URL',
  'NEON_DATABASE_URL_UNPOOLED',
  'POSTGRES_URL',
  'POSTGRES_URL_NON_POOLING',
  'SQL_PASSWORD',
  'SQL_ADMIN_PASSWORD',
  'CHARGILY_API_KEY',
  'CHARGILY_WEBHOOK_SECRET',
  'PAYMENT_WEBHOOK_SECRET',
  'ADMIN_BOOTSTRAP_TOKEN',
  'FIREBASE_SERVICE_ACCOUNT',
];

const SECRET_VALUE_ENV_NAMES = [
  'GEMINI_API_KEY',
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'NEON_DATABASE_URL',
  'NEON_DATABASE_URL_UNPOOLED',
  'POSTGRES_URL',
  'POSTGRES_URL_NON_POOLING',
  'SQL_PASSWORD',
  'SQL_ADMIN_PASSWORD',
  'CHARGILY_API_KEY',
  'CHARGILY_WEBHOOK_SECRET',
  'PAYMENT_WEBHOOK_SECRET',
  'ADMIN_BOOTSTRAP_TOKEN',
];

const SECRET_REGEX_PATTERNS: Array<{ id: string; label: string; regex: RegExp }> = [
  { id: 'pem_key', label: 'PEM private key block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/g },
  { id: 'pg_uri', label: 'PostgreSQL connection URI', regex: /postgres(?:ql)?:\/\/[^\s"'`<>]+/gi },
  { id: 'firebase_admin', label: 'Server-only firebase-admin SDK import', regex: /\bfirebase-admin\b/g },
  { id: 'sk_key', label: 'Secret sk-* key token', regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'google_api_key', label: 'Google Cloud / Gemini API key not matching public Firebase web key', regex: /AIza[0-9A-Za-z_-]{30,}/g },
];

export interface BundleSecretViolation {
  file: string;
  reason: string;
}

export interface BundleSecretScanResult {
  ok: boolean;
  scannedFiles: number;
  violations: BundleSecretViolation[];
}

function collectScannableFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectScannableFiles(full));
    } else if (/\.(js|mjs|cjs|css|html|json|map)$/i.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

export function scanDistDirectoryForSecrets(
  distDir: string,
  options?: {
    env?: NodeJS.ProcessEnv;
    publicFirebaseWebApiKey?: string;
  }
): BundleSecretScanResult {
  const env = options?.env ?? process.env;
  const publicFirebaseKey = options?.publicFirebaseWebApiKey ?? PUBLIC_FIREBASE_WEB_API_KEY;
  const files = collectScannableFiles(distDir);
  const violations: BundleSecretViolation[] = [];

  if (files.length === 0) {
    return {
      ok: false,
      scannedFiles: 0,
      violations: [{ file: distDir, reason: 'No built frontend files found in dist directory.' }],
    };
  }

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const relPath = path.relative(distDir, filePath) || filePath;

    for (const envName of SERVER_ONLY_ENV_NAMES) {
      const envRegex = new RegExp(`\\b${envName}\\b`);
      if (envRegex.test(content)) {
        violations.push({
          file: relPath,
          reason: `Server-only environment identifier "${envName}" detected in client bundle.`,
        });
      }
    }

    for (const secretKey of SECRET_VALUE_ENV_NAMES) {
      const secretVal = (env[secretKey] || '').trim();
      if (secretVal.length >= 8 && content.includes(secretVal)) {
        violations.push({
          file: relPath,
          reason: `Live secret value for "${secretKey}" detected in client bundle.`,
        });
      }
    }

    for (const pattern of SECRET_REGEX_PATTERNS) {
      pattern.regex.lastIndex = 0;
      const matches = content.match(pattern.regex);
      if (!matches) continue;

      if (pattern.id === 'google_api_key') {
        const unexpected = matches.filter((m) => m !== publicFirebaseKey);
        if (unexpected.length === 0) continue;
      }

      violations.push({
        file: relPath,
        reason: `${pattern.label} detected in client bundle.`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    violations,
  };
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const distDir = path.resolve(process.cwd(), 'dist');
  const result = scanDistDirectoryForSecrets(distDir);
  if (!result.ok) {
    console.error(
      JSON.stringify({
        event: 'bundle_secret_scan_failed',
        scannedFiles: result.scannedFiles,
        violations: result.violations,
      })
    );
    process.exit(1);
  }
  console.log(
    JSON.stringify({
      event: 'bundle_secret_scan_passed',
      scannedFiles: result.scannedFiles,
    })
  );
}
