import type { ClientConfig, PoolConfig } from 'pg';

export const PLACEHOLDER_DB_VALUES = new Set([
  'my_gemini_api_key',
  'my_app_url',
  'changeme',
  'replace_me',
  'your_api_key_here',
  'your_secret_here',
  'secret',
  'placeholder',
]);

export function isPlaceholderOrEmptyDbValue(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (PLACEHOLDER_DB_VALUES.has(lower)) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  return false;
}

export function parseSqlHostAndPort(
  rawHost: string,
  env: NodeJS.ProcessEnv = process.env,
  defaultPort = 5432
): { host: string; port: number } {
  const hostTrimmed = rawHost.trim();

  // 1. If SQL_PORT is set (non-empty, numeric), use it and host as given.
  if (env.SQL_PORT) {
    const p = Number(env.SQL_PORT);
    if (Number.isInteger(p) && p > 0) return { host: hostTrimmed, port: p };
    // Else fall through to default port if invalid.
  }

  // 2. Unix socket: starts with '/', no port parsing.
  if (hostTrimmed.startsWith('/')) {
    return { host: hostTrimmed, port: defaultPort };
  }

  // 3. Bracketed IPv6: host like [ipv6]:port
  if (hostTrimmed.startsWith('[')) {
    const rightBracketIdx = hostTrimmed.indexOf(']');
    if (rightBracketIdx > -1) {
      // Check for optional port after ']': host:port)
      const afterBracket = hostTrimmed.slice(rightBracketIdx + 1);
      if (afterBracket.startsWith(':')) {
        const portStr = afterBracket.slice(1);
        const p = Number(portStr);
        if (Number.isInteger(p) && p > 0) {
          return { host: hostTrimmed.slice(1, rightBracketIdx), port: p };
        }
      }
      // No port after bracket
      return { host: hostTrimmed.slice(1, rightBracketIdx), port: defaultPort };
    }
    // Invalid bracket part: treat as regular host? Maybe just return as is.
    return { host: hostTrimmed, port: defaultPort };
  }

  // 4. Detect IPv6 address (multiple colons, e.g., ::1, 2001:db8::1)
  // If the host contains more than one colon, treat as IPv6 without port.
  const colonCount = hostTrimmed.split(':').length - 1;
  if (colonCount > 1) {
    return { host: hostTrimmed, port: defaultPort };
  }

  // 5. Single colon: possible host:port
  if (hostTrimmed.includes(':')) {
    const parts = hostTrimmed.split(':');
    const portStr = parts[parts.length - 1];
    const p = Number(portStr);
    if (Number.isInteger(p) && p > 0) {
      // Ensure the remaining part is not empty (valid host)
      const host = parts.slice(0, -1).join(':');
      if (host) {
        return { host, port: p };
      }
    }
  }

  // 6. No colon: plain hostname, use default port
  return { host: hostTrimmed, port: defaultPort };
}

export interface ParsedDatabaseUrl {
  sourceEnvVar: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  useSsl: boolean;
  isSslExplicitlyDisabled: boolean;
  isPooledEndpoint: boolean;
  isNeonHost: boolean;
}

const POOLED_URL_ENV_KEYS = ['NEON_DATABASE_URL', 'DATABASE_URL', 'POSTGRES_URL'] as const;
const UNPOOLED_URL_ENV_KEYS = [
  'NEON_DATABASE_URL_UNPOOLED',
  'DATABASE_URL_UNPOOLED',
  'POSTGRES_URL_NON_POOLING',
] as const;

export function selectDatabaseUrlFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  options?: { preferUnpooled?: boolean }
): { key: string; rawUrl: string } | null {
  const orderedKeys = options?.preferUnpooled
    ? [...UNPOOLED_URL_ENV_KEYS, ...POOLED_URL_ENV_KEYS]
    : [...POOLED_URL_ENV_KEYS, ...UNPOOLED_URL_ENV_KEYS];

  for (const key of orderedKeys) {
    const candidate = env[key];
    if (!isPlaceholderOrEmptyDbValue(candidate)) {
      return { key, rawUrl: candidate!.trim() };
    }
  }
  return null;
}

export function parsePostgresConnectionUrl(
  rawUrl: string,
  sourceEnvVar = 'DATABASE_URL',
  env: NodeJS.ProcessEnv = process.env
): { parsed?: ParsedDatabaseUrl; error?: string } {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return { error: `${sourceEnvVar} must be a valid PostgreSQL connection URL` };
  }

  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    return { error: `${sourceEnvVar} must use the postgres:// or postgresql:// scheme` };
  }

  let host = decodeURIComponent(url.hostname || '').trim();
  // Strip brackets if present for IPv6 addresses (they are only for URL notation)
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  const user = decodeURIComponent(url.username || '').trim();
  const password = decodeURIComponent(url.password || '');
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, '')).trim();
  const port = url.port ? Number(url.port) : 5432;

  if (!host) {
    return { error: `${sourceEnvVar} is missing a PostgreSQL hostname` };
  }
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return { error: `${sourceEnvVar} specifies an invalid PostgreSQL port` };
  }
  if (!user) {
    return { error: `${sourceEnvVar} is missing a PostgreSQL username` };
  }
  if (!database) {
    return { error: `${sourceEnvVar} is missing a target database name` };
  }

  const sslModeParam = (url.searchParams.get('sslmode') || '').trim().toLowerCase();
  const sslParam = (url.searchParams.get('ssl') || '').trim().toLowerCase();
  const envSsl = (env.SQL_SSL || '').trim().replace(/^["']+|["']+$/g, '').trim().toLowerCase();
  const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const isNeonHost = host.endsWith('.neon.tech') || host.endsWith('.neon.build');

  const isSslExplicitlyDisabled =
    sslModeParam === 'disable' ||
    sslParam === 'false' ||
    sslParam === '0' ||
    (!sslModeParam && !sslParam && envSsl === 'disable' && isLocalHost);

  const useSsl =
    !isSslExplicitlyDisabled &&
    (isNeonHost ||
      sslModeParam === 'require' ||
      sslModeParam === 'verify-ca' ||
      sslModeParam === 'verify-full' ||
      sslModeParam === 'prefer' ||
      sslParam === 'true' ||
      sslParam === '1' ||
      envSsl === 'require' ||
      envSsl === 'true' ||
      !isLocalHost);

  const isPooledEndpoint =
    host.includes('-pooler.') ||
    url.searchParams.get('pgbouncer') === 'true' ||
    url.searchParams.get('pool_mode') === 'transaction';

  return {
    parsed: {
      sourceEnvVar,
      host,
      port,
      user,
      password,
      database,
      useSsl,
      isSslExplicitlyDisabled,
      isPooledEndpoint,
      isNeonHost,
    },
  };
}

export interface ResolvedPgConnection {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string | undefined;
  useSsl: boolean;
  isUnixSocketHost: boolean;
  isPooledEndpoint: boolean;
  isNeonHost: boolean;
  source: 'url' | 'discrete';
  sourceEnvVar?: string;
}

export function resolvePgConnection(options?: {
  env?: NodeJS.ProcessEnv;
  preferUnpooled?: boolean;
  useAdminCreds?: boolean;
  databaseOverride?: string;
  defaultLocalhostDb?: string;
}): ResolvedPgConnection {
  const env = options?.env ?? process.env;
  const selectedUrl = selectDatabaseUrlFromEnv(env, {
    preferUnpooled: options?.preferUnpooled,
  });

  if (selectedUrl) {
    const { parsed, error } = parsePostgresConnectionUrl(selectedUrl.rawUrl, selectedUrl.key, env);
    if (!parsed) {
      throw new Error(error || `Invalid PostgreSQL connection URL in ${selectedUrl.key}`);
    }
    const resolvedDatabase = options?.databaseOverride || parsed.database;
    const nodeEnv = (env.NODE_ENV || '').trim().toLowerCase();
    // A DATABASE_URL must never bypass test-database name validation: in test
    // mode the resolved database must be an isolated *_test database. This
    // prevents a production DATABASE_URL from being used accidentally during QA.
    if (nodeEnv === 'test' && !resolvedDatabase.endsWith('_test')) {
      throw new Error(
        `Refusing test-mode PostgreSQL connection to non-test database "${resolvedDatabase}" from ${selectedUrl.key}.`
      );
    }
    return {
      host: parsed.host,
      port: parsed.port,
      user: parsed.user,
      password: parsed.password,
      database: resolvedDatabase,
      useSsl: parsed.useSsl,
      isUnixSocketHost: false,
      isPooledEndpoint: parsed.isPooledEndpoint,
      isNeonHost: parsed.isNeonHost,
      source: 'url',
      sourceEnvVar: parsed.sourceEnvVar,
    };
  }

  const rawHost = (env.SQL_HOST || '127.0.0.1').trim();
  const { host, port } = parseSqlHostAndPort(rawHost, env);
  const isUnixSocketHost = host.startsWith('/');
  const rawSsl = (env.SQL_SSL || 'disable').trim().replace(/^["']+|["']+$/g, '').trim().toLowerCase();
  const useSsl = !isUnixSocketHost && (rawSsl === 'require' || rawSsl === 'true');

  const rawDb = (options?.databaseOverride || env.SQL_DB_NAME || env.SQL_DB_NAME_TEST || '').trim();
  const isTest =
    (env.NODE_ENV || '').trim().toLowerCase() === 'test' ||
    rawDb.endsWith('_test') ||
    !env.SQL_DB_NAME;

  const appUser = (env.SQL_USER || 'postgres').trim();
  const appPassword =
    env.SQL_PASSWORD !== undefined && env.SQL_PASSWORD.trim() !== ''
      ? env.SQL_PASSWORD
      : isTest
      ? 'postgres_test_password'
      : '';

  let user = appUser;
  let password = appPassword;

  if (options?.useAdminCreds && env.SQL_ADMIN_USER && env.SQL_ADMIN_PASSWORD) {
    const adminUser = env.SQL_ADMIN_USER.trim();
    const adminPassword = env.SQL_ADMIN_PASSWORD.trim();
    if (adminUser !== 'postgres' || appUser === 'postgres') {
      user = adminUser;
      password = adminPassword;
    }
  }

  return {
    host,
    port,
    user,
    password,
    database:
      options?.databaseOverride ||
      env.SQL_DB_NAME ||
      (isTest ? 'fahamni_test' : options?.defaultLocalhostDb),
    useSsl,
    isUnixSocketHost,
    isPooledEndpoint: false,
    isNeonHost: host.endsWith('.neon.tech') || host.endsWith('.neon.build'),
    source: 'discrete',
  };
}

export function buildPgPoolOrClientConfig(options?: {
  env?: NodeJS.ProcessEnv;
  preferUnpooled?: boolean;
  useAdminCreds?: boolean;
  databaseOverride?: string;
  defaultLocalhostDb?: string;
  connectionTimeoutMillis?: number;
}): ClientConfig & PoolConfig & { _meta: ResolvedPgConnection } {
  const resolved = resolvePgConnection(options);
  return {
    host: resolved.host,
    port: resolved.port,
    user: resolved.user,
    password: resolved.password,
    database: resolved.database,
    connectionTimeoutMillis: options?.connectionTimeoutMillis ?? 10_000,
    ...(resolved.useSsl ? { ssl: { rejectUnauthorized: true } } : {}),
    _meta: resolved,
  };
}
