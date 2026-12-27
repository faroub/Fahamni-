import fs from 'fs';
import path from 'path';
import { FIREBASE_PROJECT_ID } from '../lib/firebase-admin.ts';
import {
  isPlaceholderOrEmptyDbValue,
  parsePostgresConnectionUrl,
  selectDatabaseUrlFromEnv,
} from '../db/connectionConfig.ts';
import { validatePaymentGatewayConfig } from '../services/paymentGateway.ts';

export type DocumentStorageMode = 'single_replica_local' | 'shared_posix' | 's3';

export class StartupConfigError extends Error {
  missingOrInvalid: string[];

  constructor(message: string, missingOrInvalid: string[]) {
    super(message);
    this.name = 'StartupConfigError';
    this.missingOrInvalid = missingOrInvalid;
  }
}

export interface AppRuntimeConfig {
  nodeEnv: 'development' | 'production' | 'test';
  isProduction: boolean;
  port: number;
  trustProxyHops: number;
  appOrigin: string | null;
  allowedCorsOrigins: string[];
  frameAncestors: string[];
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  geminiConfigured: boolean;
  sqlConfigured: boolean;
  firebaseProjectId: string;
  schedulerEnabled: boolean;
  sqlPoolMax: number;
  sqlConnectionTimeoutMs: number;
  sqlIdleTimeoutMs: number;
  sqlStatementTimeoutMs: number;
  sqlSslMode: 'disable' | 'require';
  documentStorageMode: DocumentStorageMode;
  documentStorageRoot: string;
  s3Bucket: string | null;
  s3Region: string;
  s3Endpoint: string | null;
  s3ForcePathStyle: boolean;
  deploymentReplicas: number;
  paymentProviderMode: 'live' | 'test' | 'unconfigured';
}

const PLACEHOLDER_SECRETS = new Set([
  'my_gemini_api_key',
  'my_app_url',
  'changeme',
  'replace_me',
  'your_api_key_here',
  'your_secret_here',
  'secret',
  'placeholder',
]);

function isPlaceholderOrEmpty(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_SECRETS.has(lower)) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  return false;
}

function parseBoundedInt(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  min: number,
  max: number,
  errors: string[]
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    errors.push(`${key} must be an integer between ${min} and ${max}`);
    return fallback;
  }
  return parsed;
}

function normalizeOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function validateStartupEnvironment(
  optionsOrEnv?: { requireDistIndex?: boolean; distIndexPath?: string } | NodeJS.ProcessEnv,
  options?: {
    requireDistIndex?: boolean;
    distIndexPath?: string;
  }
): AppRuntimeConfig {
  const env = (optionsOrEnv && 'NODE_ENV' in optionsOrEnv ? optionsOrEnv : process.env) as NodeJS.ProcessEnv;
  const opts = options ?? (optionsOrEnv && !('NODE_ENV' in optionsOrEnv) ? (optionsOrEnv as { requireDistIndex?: boolean; distIndexPath?: string }) : undefined);
  const errors: string[] = [];
  const rawEnv = (env.NODE_ENV || 'development').trim().toLowerCase();
  const nodeEnv: 'development' | 'production' | 'test' =
    rawEnv === 'production' ? 'production' : rawEnv === 'test' ? 'test' : 'development';
  const isProduction = nodeEnv === 'production';

  // In production (e.g. Cloud Run), honor PORT. In development, bind port 3000
  // (AI Studio's preview proxy listens on 8080 with PORT=8080 in env and forwards to 3000).
  const port = isProduction
    ? parseBoundedInt(env, 'PORT', 3000, 1, 65535, errors)
    : parseBoundedInt(env, 'DEV_PORT', 3000, 1, 65535, errors);
  const trustProxyHops = parseBoundedInt(env, 'TRUST_PROXY_HOPS', 1, 0, 10, errors);

  // Database configuration validation (supports Neon/PostgreSQL URLs and discrete SQL_* parameters)
  // WARNING: ALLOW_EMPTY_SQL_PASSWORD=true is for local development without password only. IT MUST NEVER BE USED IN PRODUCTION.
  const selectedDbUrl = selectDatabaseUrlFromEnv(env, { preferUnpooled: false });
  const selectedUnpooledDbUrl = selectDatabaseUrlFromEnv(env, { preferUnpooled: true });

  const sqlPoolMax = parseBoundedInt(env, 'SQL_POOL_MAX', 15, 2, 100, errors);
  const sqlConnectionTimeoutMs = parseBoundedInt(
    env,
    'SQL_POOL_CONNECTION_TIMEOUT_MS',
    10_000,
    1_000,
    60_000,
    errors
  );
  const sqlIdleTimeoutMs = parseBoundedInt(
    env,
    'SQL_POOL_IDLE_TIMEOUT_MS',
    30_000,
    1_000,
    300_000,
    errors
  );
  const sqlStatementTimeoutMs = parseBoundedInt(
    env,
    'SQL_STATEMENT_TIMEOUT_MS',
    30_000,
    1_000,
    300_000,
    errors
  );

  let sqlConfigured = false;
  let sqlSslMode: 'disable' | 'require' = 'disable';

  if (selectedDbUrl) {
    const { parsed, error } = parsePostgresConnectionUrl(
      selectedDbUrl.rawUrl,
      selectedDbUrl.key,
      env
    );
    if (error || !parsed) {
      errors.push(error || `${selectedDbUrl.key} is invalid`);
    } else {
      const hasPassword =
        !isPlaceholderOrEmptyDbValue(parsed.password) ||
        env.ALLOW_EMPTY_SQL_PASSWORD === 'true';
      sqlConfigured = hasPassword;
      sqlSslMode = parsed.useSsl ? 'require' : 'disable';

      if (isProduction) {
        if (!hasPassword) {
          errors.push(`${parsed.sourceEnvVar} must include a non-empty password in production`);
        }
        if (env.ALLOW_EMPTY_SQL_PASSWORD === 'true') {
          errors.push(
            'ALLOW_EMPTY_SQL_PASSWORD=true is strictly prohibited in production environments'
          );
        }
        if (parsed.password === 'postgres_test_password') {
          errors.push(
            'Default test password "postgres_test_password" is strictly prohibited in production; set a secure production database password'
          );
        }
        if (!parsed.useSsl) {
          errors.push(
            `TLS/SSL (sslmode=require) is strictly required in production for ${parsed.sourceEnvVar}`
          );
        }
      }
    }

    if (selectedUnpooledDbUrl && selectedUnpooledDbUrl.key !== selectedDbUrl.key) {
      const unpooledCheck = parsePostgresConnectionUrl(
        selectedUnpooledDbUrl.rawUrl,
        selectedUnpooledDbUrl.key,
        env
      );
      if (unpooledCheck.error) {
        errors.push(unpooledCheck.error);
      }
    }
  } else {
    const hasSqlHost = !isPlaceholderOrEmpty(env.SQL_HOST);
    const hasSqlUser = !isPlaceholderOrEmpty(env.SQL_USER);
    const hasSqlDbName = !isPlaceholderOrEmpty(env.SQL_DB_NAME);
    const hasSqlPassword =
      !isPlaceholderOrEmpty(env.SQL_PASSWORD) || env.ALLOW_EMPTY_SQL_PASSWORD === 'true';
    sqlConfigured = hasSqlHost && hasSqlUser && hasSqlDbName && hasSqlPassword;

    if (isProduction) {
      if (!hasSqlHost) errors.push('SQL_HOST is required');
      if (!hasSqlUser) errors.push('SQL_USER is required');
      if (!hasSqlDbName) errors.push('SQL_DB_NAME is required');
      if (!hasSqlPassword) errors.push('SQL_PASSWORD is required');

      if (env.ALLOW_EMPTY_SQL_PASSWORD === 'true') {
        errors.push(
          'ALLOW_EMPTY_SQL_PASSWORD=true is strictly prohibited in production environments'
        );
      }

      if (
        env.SQL_PASSWORD === 'postgres_test_password' ||
        env.SQL_ADMIN_PASSWORD === 'postgres_test_password'
      ) {
        errors.push(
          'Default test password "postgres_test_password" is strictly prohibited in production; set a secure production SQL_PASSWORD'
        );
      }
    }

    const rawHost = (env.SQL_HOST || '').trim();
    const isUnixSocketHost = rawHost.startsWith('/');

    const rawSsl =
      (env.SQL_SSL ?? '').trim().replace(/^["']+|["']+$/g, '').trim().toLowerCase() ||
      'disable';
    if (
      rawSsl !== 'disable' &&
      rawSsl !== 'false' &&
      rawSsl !== 'require' &&
      rawSsl !== 'true'
    ) {
      errors.push('SQL_SSL must be one of disable, false, require, true');
    }
    sqlSslMode = rawSsl === 'require' || rawSsl === 'true' ? 'require' : 'disable';

    if (isProduction && !isUnixSocketHost && sqlSslMode !== 'require') {
      errors.push('SQL_SSL=require is strictly required in production when connecting via TCP/IP');
    }
  }

  // AI configuration bounds
  parseBoundedInt(env, 'AI_RATE_LIMIT_USER_PER_MIN', 12, 1, 600, errors);
  parseBoundedInt(env, 'AI_RATE_LIMIT_IP_PER_MIN', 30, 1, 2000, errors);
  parseBoundedInt(env, 'GEMINI_MAX_CONCURRENCY', 20, 1, 200, errors);
  parseBoundedInt(env, 'GEMINI_MAX_USER_CONCURRENCY', 2, 1, 20, errors);
  parseBoundedInt(env, 'GEMINI_TIMEOUT_MS', 45_000, 1_000, 120_000, errors);
  parseBoundedInt(env, 'PAYMENT_WEBHOOK_TOLERANCE_SECONDS', 300, 30, 900, errors);

  const geminiConfigured =
    !isPlaceholderOrEmpty(env.GEMINI_API_KEY) ||
    env.ENABLE_MOCK_AI === 'true' ||
    env.GEMINI_API_KEY === 'mock-test-key' ||
    env.GEMINI_API_KEY === 'qa-mock-key';
  if (isProduction && !geminiConfigured) {
    errors.push('GEMINI_API_KEY must be set to a valid server API key in production');
  }

  // Firebase project validation — single authoritative source.
  // firebase-admin.ts initializes Firebase Admin and validates token audience/issuer
  // against the projectId in firebase-applet-config.json. That same value is the one
  // source of truth here. An environment-level FIREBASE_PROJECT_ID is rejected if it
  // conflicts, so tokens from the wrong Firebase project can never authenticate.
  if (!FIREBASE_PROJECT_ID || isPlaceholderOrEmpty(FIREBASE_PROJECT_ID)) {
    errors.push('Firebase projectId is missing or set to a placeholder in firebase-applet-config.json');
  } else if (isProduction && isPlaceholderOrEmpty(FIREBASE_PROJECT_ID)) {
    errors.push('Firebase projectId is missing or set to a placeholder in production');
  }

  const envFirebaseProjectId = (env.FIREBASE_PROJECT_ID || '').trim();
  if (
    envFirebaseProjectId &&
    envFirebaseProjectId !== FIREBASE_PROJECT_ID
  ) {
    errors.push(
      `FIREBASE_PROJECT_ID ("${envFirebaseProjectId}") conflicts with the authoritative Firebase projectId ("${FIREBASE_PROJECT_ID}") from firebase-applet-config.json`
    );
  }

  // Admin bootstrap configuration pairing check (fail fast if misconfigured)
  const bootstrapEmail = (env.ADMIN_BOOTSTRAP_EMAIL ?? '').trim();
  const bootstrapToken = (env.ADMIN_BOOTSTRAP_TOKEN ?? '').trim();
  if (bootstrapEmail || bootstrapToken) {
    if (!bootstrapEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bootstrapEmail)) {
      errors.push('ADMIN_BOOTSTRAP_EMAIL must be a valid email address when bootstrap is configured');
    }
    if (!bootstrapToken || bootstrapToken.length < 24 || isPlaceholderOrEmpty(bootstrapToken)) {
      errors.push('ADMIN_BOOTSTRAP_TOKEN must be at least 24 characters when bootstrap is configured');
    }
  }

  // Payment gateway configuration validation (fail closed on missing/invalid CHARGILY_MODE or partial credentials)
  const paymentValidation = validatePaymentGatewayConfig(env);
  if (!paymentValidation.valid) {
    errors.push(...paymentValidation.errors);
  }

  // Document storage topology & multi-replica deployment guard (strictly fail-closed in production)
  const cleanedStorageMode = (env.DOCUMENT_STORAGE_MODE ?? '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim()
    .toLowerCase();
  const rawStorageMode = cleanedStorageMode || 'single_replica_local';
  const isValidStorageMode =
    rawStorageMode === 'single_replica_local' ||
    rawStorageMode === 'shared_posix' ||
    rawStorageMode === 's3';
  const validStorageModeList = isProduction
    ? '"single_replica_local", "shared_posix", or "s3"'
    : '"single_replica_local", "shared_posix", or "s3"';
  if (!isValidStorageMode && isProduction) {
    errors.push(`DOCUMENT_STORAGE_MODE must be either ${validStorageModeList}`);
  }
  const documentStorageMode: DocumentStorageMode =
    rawStorageMode === 'shared_posix' ? 'shared_posix' : rawStorageMode === 's3' ? 's3' : 'single_replica_local';

  const deploymentReplicas = parseBoundedInt(env, 'DEPLOYMENT_REPLICAS', 1, 1, 100, errors);
  const explicitStorageRoot = (env.DOCUMENT_STORAGE_ROOT ?? '').trim();
  const defaultStorageRoot =
    env.VERCEL === '1'
      ? path.join('/tmp', 'fahamni-documents')
      : path.join('storage', 'documents');
  const documentStorageRoot = path.resolve(
    process.cwd(),
    explicitStorageRoot || defaultStorageRoot
  );

  if (documentStorageMode === 'shared_posix' && isPlaceholderOrEmpty(explicitStorageRoot)) {
    errors.push(
      'DOCUMENT_STORAGE_ROOT must be explicitly configured to the shared persistent mount path when DOCUMENT_STORAGE_MODE=shared_posix'
    );
  }

  // S3-compatible cloud storage configuration
  let s3Bucket: string | null = null;
  let s3Region = 'us-east-1';
  let s3Endpoint: string | null = null;
  let s3ForcePathStyle = false;

  if (documentStorageMode === 's3') {
    s3Bucket = (env.S3_BUCKET || '').trim() || null;
    s3Region = (env.S3_REGION || 'us-east-1').trim() || 'us-east-1';
    s3Endpoint = (env.S3_ENDPOINT || '').trim() || null;
    s3ForcePathStyle = (env.S3_FORCE_PATH_STYLE || '').trim().toLowerCase() === 'true';

    if (!s3Bucket) {
      errors.push('S3_BUCKET is required when DOCUMENT_STORAGE_MODE=s3');
    }
    if (isProduction && !s3Bucket) {
      errors.push(
        'S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required for S3-compatible storage in production'
      );
    }
  }

  if (isProduction && deploymentReplicas > 1 && documentStorageMode === 'single_replica_local') {
    errors.push(
      'Multi-replica production deployments (DEPLOYMENT_REPLICAS > 1) cannot use DOCUMENT_STORAGE_MODE=single_replica_local; configure a shared persistent POSIX mount (DOCUMENT_STORAGE_MODE=shared_posix + DOCUMENT_STORAGE_ROOT) or use cloud storage (DOCUMENT_STORAGE_MODE=s3)'
    );
  }

  // Origin / CORS validation
  let appOrigin: string | null = null;
  if (!isPlaceholderOrEmpty(env.APP_URL)) {
    appOrigin = normalizeOrigin(env.APP_URL!);
    if (!appOrigin) {
      errors.push('APP_URL must be a valid http:// or https:// URL');
    } else if (isProduction && !appOrigin.startsWith('https://')) {
      errors.push('APP_URL must use https:// in production');
    }
  } else if (isProduction) {
    errors.push('APP_URL must be configured in production');
  }

  const allowedOriginsSet = new Set<string>();
  if (appOrigin) {
    allowedOriginsSet.add(appOrigin);
  }

  if (env.CORS_ALLOWED_ORIGINS && env.CORS_ALLOWED_ORIGINS.trim()) {
    for (const part of env.CORS_ALLOWED_ORIGINS.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed === '*') {
        if (isProduction) {
          errors.push('CORS_ALLOWED_ORIGINS must never contain wildcard "*"');
        }
        continue;
      }
      const norm = normalizeOrigin(trimmed);
      if (!norm) {
        errors.push(`CORS_ALLOWED_ORIGINS contains invalid origin "${trimmed}"`);
      } else {
        allowedOriginsSet.add(norm);
      }
    }
  }

  if (!isProduction) {
    allowedOriginsSet.add(`http://localhost:${port}`);
    allowedOriginsSet.add(`http://127.0.0.1:${port}`);
    allowedOriginsSet.add('https://aistudio.google.com');
  }

  // Frame-ancestors policy always preserves AI Studio preview framing while blocking arbitrary clickjacking
  const baselineFrameAncestors = [
    "'self'",
    'https://aistudio.google.com',
    'https://*.google.com',
    'https://*.googleusercontent.com',
    'https://localhost.corp.google.com:26001',
  ];
  const rawCspHeaderValue = (env.CSP_HEADER_VALUE || '')
    .replace(/^frame-ancestors\s+/i, '')
    .replace(/;+$/g, '')
    .trim();
  const rawFrameAncestors = (env.CSP_FRAME_ANCESTORS || '').trim();
  const extraFrameAncestors = `${rawCspHeaderValue} ${rawFrameAncestors}`
    .split(/\s+/)
    .map((token) => token.replace(/;+$/g, '').trim())
    .filter(Boolean);
  const frameAncestors = Array.from(
    new Set([...baselineFrameAncestors, ...extraFrameAncestors])
  );

  const rawLogLevel = (env.LOG_LEVEL || (isProduction ? 'info' : 'info')).trim().toLowerCase();
  const logLevel: 'debug' | 'info' | 'warn' | 'error' =
    rawLogLevel === 'debug' ||
    rawLogLevel === 'warn' ||
    rawLogLevel === 'error'
      ? rawLogLevel
      : 'info';

  const rawSchedulerEnabled = (env.SCHEDULER_ENABLED || 'true').trim().toLowerCase();
  if (rawSchedulerEnabled !== 'true' && rawSchedulerEnabled !== 'false') {
    errors.push('SCHEDULER_ENABLED must be true or false');
  }
  const schedulerEnabled = rawSchedulerEnabled !== 'false';

  const requireDistIndex = opts?.requireDistIndex ?? isProduction;
  if (requireDistIndex) {
    const distIndexPath =
      opts?.distIndexPath ?? path.resolve(process.cwd(), 'dist', 'index.html');
    if (!fs.existsSync(distIndexPath)) {
      errors.push(
        `Built frontend bundle missing at ${distIndexPath}. Run "npm run build" before starting in production.`
      );
    }
  }

  if (errors.length > 0) {
    throw new StartupConfigError(
      `Invalid application startup configuration: ${errors.join('; ')}`,
      errors
    );
  }

  return {
    nodeEnv,
    isProduction,
    port,
    trustProxyHops,
    appOrigin,
    allowedCorsOrigins: [...allowedOriginsSet],
    frameAncestors,
    logLevel,
    geminiConfigured,
    sqlConfigured,
    firebaseProjectId: FIREBASE_PROJECT_ID,
    schedulerEnabled,
    sqlPoolMax,
    sqlConnectionTimeoutMs,
    sqlIdleTimeoutMs,
    sqlStatementTimeoutMs,
    sqlSslMode,
    documentStorageMode,
    documentStorageRoot,
    s3Bucket,
    s3Region,
    s3Endpoint,
    s3ForcePathStyle,
    deploymentReplicas,
    paymentProviderMode: paymentValidation.status.mode,
  };
}

export function formatStartupConfigSummary(config: AppRuntimeConfig): string {
  const isTestConfig =
    config.nodeEnv === 'test' ||
    config.paymentProviderMode === 'test' ||
    (Boolean(config.appOrigin) &&
      (config.appOrigin!.includes('localhost') || config.appOrigin!.includes('127.0.0.1')));

  return [
    '================================================================================',
    '[FAHAMNI RUNTIME CONFIGURATION SUMMARY]',
    '================================================================================',
    `  Node Environment:        ${config.nodeEnv}`,
    `  Production Profile:      ${config.isProduction}`,
    `  Server Port:             ${config.port}`,
    `  Trust Proxy Hops:        ${config.trustProxyHops}`,
    `  App Origin:              ${config.appOrigin || 'UNCONFIGURED'}`,
    `  Log Level:               ${config.logLevel}`,
    `  PostgreSQL Configured:   ${config.sqlConfigured}`,
    `  PostgreSQL SSL Mode:     ${config.sqlSslMode}`,
    `  Gemini AI Configured:    ${config.geminiConfigured}`,
    `  Payment Provider Mode:   ${config.paymentProviderMode}`,
    `  Scheduler Enabled:       ${config.schedulerEnabled}`,
    `  Document Storage Mode:   ${config.documentStorageMode}`,
    `  Document Storage Root:   ${config.documentStorageRoot}`,
    config.s3Bucket
      ? `  S3 Bucket:               ${config.s3Bucket} (${config.s3Region}${config.s3Endpoint ? `, endpoint=${config.s3Endpoint}` : ''})`
      : `  S3 Bucket:               not configured`,
    `  Deployment Replicas:     ${config.deploymentReplicas}`,
    `  Test Mode Configuration: ${isTestConfig}`,
    '================================================================================',
  ].join('\n');
}
