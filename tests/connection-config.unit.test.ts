import 'dotenv/config';
import assert from 'node:assert/strict';
import {
  parsePostgresConnectionUrl,
  selectDatabaseUrlFromEnv,
  resolvePgConnection,
  buildPgPoolOrClientConfig,
  isPlaceholderOrEmptyDbValue,
  parseSqlHostAndPort,
  type ParsedDatabaseUrl,
  type ResolvedPgConnection,
} from '../src/db/connectionConfig.ts';

function overrideEnv(vars: Record<string, string | undefined>) {
  const originals = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    if (originals.has(key)) continue;
    originals.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  return () => {
    for (const [key, orig] of originals) {
      if (orig === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = orig;
      }
    }
  };
}

let passedCount = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  process.stdout.write(`  - ${name} ... `);
  try {
    await fn();
    process.stdout.write('OK\n');
    passedCount += 1;
  } catch (err) {
    process.stdout.write('FAIL\n');
    throw err;
  }
}

async function main() {
  console.log('\n=== CONNECTION CONFIGURATION REGRESSION TESTS ===\n');

  // 1. URL parsing precedence
  await runTest('1a. selectDatabaseUrlFromEnv prefers pooled URLs when preferUnpooled=false', () => {
    const cleanup = overrideEnv({
      DATABASE_URL: 'postgresql://pooled@host/pool',
      POSTGRES_URL: 'postgresql://other@host/other',
      NEON_DATABASE_URL: 'postgresql://neon@host/neon',
      NEON_DATABASE_URL_UNPOOLED: 'postgresql://unpooled@host/unpool',
    });
    const result = selectDatabaseUrlFromEnv(process.env, { preferUnpooled: false });
    assert.ok(result);
    assert.equal(result.key, 'NEON_DATABASE_URL');
    cleanup();
  });

  await runTest('1b. selectDatabaseUrlFromEnv prefers unpooled URLs when preferUnpooled=true', () => {
    const cleanup = overrideEnv({
      DATABASE_URL: 'postgresql://pooled@host/pool',
      POSTGRES_URL: 'postgresql://other@host/other',
      NEON_DATABASE_URL: 'postgresql://neon@host/neon',
      NEON_DATABASE_URL_UNPOOLED: 'postgresql://unpooled@host/unpool',
    });
    const result = selectDatabaseUrlFromEnv(process.env, { preferUnpooled: true });
    assert.ok(result);
    assert.equal(result.key, 'NEON_DATABASE_URL_UNPOOLED');
    cleanup();
  });

  await runTest('1c. selectDatabaseUrlFromEnv falls back correctly', () => {
    const cleanup = overrideEnv({
      DATABASE_URL: '',
      NEON_DATABASE_URL_UNPOOLED: 'postgresql://unpooled@host/unpool',
    });
    const result = selectDatabaseUrlFromEnv(process.env, { preferUnpooled: false });
    assert.ok(result);
    assert.equal(result.key, 'NEON_DATABASE_URL_UNPOOLED');
    cleanup();
  });

  await runTest('1d. selectDatabaseUrlFromEnv returns null when all unknown', () => {
    const cleanup = overrideEnv({
      DATABASE_URL: '',
      POSTGRES_URL: '',
      NEON_DATABASE_URL: '',
      NEON_DATABASE_URL_UNPOOLED: '',
    });
    const result = selectDatabaseUrlFromEnv(process.env);
    assert.equal(result, null);
    cleanup();
  });

  // 2. URL parsing errors
  await runTest('2a. parsePostgresConnectionUrl rejects invalid URL strings', () => {
    const res = parsePostgresConnectionUrl('not-a-url');
    assert.ok(!res.parsed && res.error);
    assert.equal(res.error, 'DATABASE_URL must be a valid PostgreSQL connection URL');
  });

  await runTest('2b. parsePostgresConnectionUrl rejects wrong protocol', () => {
    const res = parsePostgresConnectionUrl('http://user@host/db');
    assert.ok(!res.parsed && res.error);
    assert.equal(res.error, 'DATABASE_URL must use the postgres:// or postgresql:// scheme');
  });

  await runTest('2c. parsePostgresConnectionUrl rejects missing hostname', () => {
    const res = parsePostgresConnectionUrl('postgresql:///db');
    assert.ok(!res.parsed && res.error);
    assert.equal(res.error, 'DATABASE_URL is missing a PostgreSQL hostname');
  });

  await runTest('2d. parsePostgresConnectionUrl rejects missing username', () => {
    const res = parsePostgresConnectionUrl('postgresql://host/db');
    assert.ok(!res.parsed && res.error);
    assert.equal(res.error, 'DATABASE_URL is missing a PostgreSQL username');
  });

  await runTest('2e. parsePostgresConnectionUrl rejects missing database', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@host');
    assert.ok(!res.parsed && res.error);
    assert.equal(res.error, 'DATABASE_URL is missing a target database name');
  });

  await runTest('2f. parsePostgresConnectionUrl rejects invalid port', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@host:0/db');
    assert.ok(!res.parsed && res.error);
    assert.equal(res.error, 'DATABASE_URL specifies an invalid PostgreSQL port');
  });

  // 3. Percent-decoding
  await runTest('3. parsePostgresConnectionUrl correctly decodes percent-encoded components', () => {
    const res = parsePostgresConnectionUrl(
      'postgresql://user%40name:p%40ss%23word@host/my%20db',
      'DATABASE_URL'
    );
    assert.ok(res.parsed);
    assert.equal(res.parsed.user, 'user@name');
    assert.equal(res.parsed.password, 'p@ss#word');
    assert.equal(res.parsed.database, 'my db');
  });

  // 4. SSL configuration
  await runTest('4a. Neon host enforces SSL by default', () => {
    const res = parsePostgresConnectionUrl(
      'postgresql://user@ep-xxx.neon.tech/db?sslmode=require',
      'DATABASE_URL'
    );
    assert.ok(res.parsed);
    assert.equal(res.parsed.useSsl, true);
    assert.equal(res.parsed.isNeonHost, true);
  });

  await runTest('4b. Neon host respects explicit SSL disable', () => {
    const res = parsePostgresConnectionUrl(
      'postgresql://user@ep-xxx.neon.tech/db?sslmode=disable',
      'DATABASE_URL'
    );
    assert.ok(res.parsed);
    assert.equal(res.parsed.useSsl, false);
    assert.equal(res.parsed.isSslExplicitlyDisabled, true);
  });

  await runTest('4c. Remote non-Neon host uses SSL by default', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@remote.example.com/db', 'DATABASE_URL');
    assert.ok(res.parsed);
    assert.equal(res.parsed.useSsl, true);
    assert.equal(res.parsed.isSslExplicitlyDisabled, false);
  });

  await runTest('4d. Localhost disables SSL by default (unless explicitly forced)', () => {
    const cleanup = overrideEnv({ SQL_SSL: undefined });
    const res = parsePostgresConnectionUrl('postgresql://user@localhost/db', 'DATABASE_URL');
    cleanup();
    assert.ok(res.parsed);
    assert.equal(res.parsed.useSsl, false);
    assert.equal(res.parsed.isSslExplicitlyDisabled, false);
  });

  await runTest('4e. Environment variable SQL_SSL=disable overrides localhost default', () => {
    const cleanup = overrideEnv({ SQL_SSL: 'disable' });
    const res = parsePostgresConnectionUrl('postgresql://user@localhost/db', 'DATABASE_URL');
    cleanup();
    assert.ok(res.parsed);
    assert.equal(res.parsed.useSsl, false);
  });

  await runTest('4f. Environment variable SQL_SSL=require overrides localhost and remote default', () => {
    const cleanup = overrideEnv({ SQL_SSL: 'require' });
    const res = parsePostgresConnectionUrl('postgresql://user@localhost/db', 'DATABASE_URL');
    cleanup();
    assert.ok(res.parsed);
    assert.equal(res.parsed.useSsl, true);
    assert.equal(res.parsed.isSslExplicitlyDisabled, false);
  });

  await runTest('4g. Non-Neon host with sslmode=prefer uses SSL', () => {
    const cleanup = overrideEnv({ SQL_SSL: undefined }); // Ensure env doesn't interfere
    const res = parsePostgresConnectionUrl('postgresql://user@remote.example.com/db?sslmode=prefer', 'DATABASE_URL');
    cleanup();
    assert.ok(res.parsed);
    assert.equal(res.parsed.useSsl, true);
  });

  await runTest('4h. .neon.build hosts also recognized as Neon', () => {
    const cleanup = overrideEnv({ SQL_SSL: undefined });
    const res = parsePostgresConnectionUrl('postgresql://user@ep-xxx.neon.build/db', 'DATABASE_URL');
    cleanup();
    assert.ok(res.parsed);
    assert.equal(res.parsed.isNeonHost, true);
  });

  // 5. Pooled endpoint detection
  await runTest('5a. Host with -pooler detected as pooled', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@ep-xxx-pooler.eu-west-2.aws.neon.tech/db', 'DATABASE_URL');
    assert.ok(res.parsed);
    assert.equal(res.parsed.isPooledEndpoint, true);
  });

  await runTest('5b. Query param pgbouncer=true detected as pooled', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@host/db?pgbouncer=true', 'DATABASE_URL');
    assert.ok(res.parsed);
    assert.equal(res.parsed.isPooledEndpoint, true);
  });

  await runTest('5c. Query param pool_mode=transaction detected as pooled', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@host/db?pool_mode=transaction', 'DATABASE_URL');
    assert.ok(res.parsed);
    assert.equal(res.parsed.isPooledEndpoint, true);
  });

  await runTest('5d. Non-pooled endpoint is false when none of the above', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@host/db', 'DATABASE_URL');
    assert.ok(res.parsed);
    assert.equal(res.parsed.isPooledEndpoint, false);
  });

  // 6. Discrete configuration parsing
  await runTest('6a. Discrete config uses default values with explicit DB name', () => {
    const cleanup = overrideEnv({
      SQL_HOST: '127.0.0.1',
      SQL_PORT: '5432',
      SQL_USER: 'postgres',
      SQL_PASSWORD: '',
      SQL_DB_NAME: 'fahamni',
      SQL_SSL: 'disable',
      NODE_ENV: undefined,
    });
    const res = resolvePgConnection();
    assert.equal(res.host, '127.0.0.1');
    assert.equal(res.port, 5432);
    assert.equal(res.user, 'postgres');
    assert.equal(res.database, 'fahamni');
    assert.equal(res.useSsl, false);
    assert.equal(res.source, 'discrete');
    cleanup();
  });

  await runTest('6b. Discrete config with all env vars set', () => {
    const cleanup = overrideEnv({
      SQL_HOST: 'db.example.com',
      SQL_PORT: '6543',
      SQL_USER: 'appuser',
      SQL_PASSWORD: 'apppass',
      SQL_DB_NAME: 'appdb',
      SQL_SSL: 'disable',
    });
    const res = resolvePgConnection();
    assert.equal(res.host, 'db.example.com');
    assert.equal(res.port, 6543);
    assert.equal(res.user, 'appuser');
    assert.equal(res.password, 'apppass');
    assert.equal(res.database, 'appdb');
    assert.equal(res.useSsl, false);
    cleanup();
  });

  await runTest('6c. Discrete config with SQL_SSL=require enables SSL', () => {
    const cleanup = overrideEnv({ SQL_SSL: 'require' });
    const res = resolvePgConnection();
    assert.equal(res.useSsl, true);
    cleanup();
  });

  await runTest('6d. Discrete config with localhost and SQL_SSL=disable keeps SSL off', () => {
    const cleanup = overrideEnv({ SQL_HOST: 'localhost', SQL_SSL: 'disable' });
    const res = resolvePgConnection();
    assert.equal(res.useSsl, false);
    cleanup();
  });

  // 7. Unix socket handling in discrete mode
  await runTest('7a. Unix socket detected from SQL_HOST starting with slash', () => {
    const cleanup = overrideEnv({ SQL_HOST: '/var/run/postgresql' });
    const res = resolvePgConnection();
    assert.equal(res.isUnixSocketHost, true);
    assert.equal(res.host, '/var/run/postgresql');
    cleanup();
  });

  // 8. Database override
  await runTest('8a. databaseOverride in resolvePgConnection takes precedence', () => {
    const cleanup = overrideEnv({ SQL_DB_NAME: 'origdb' });
    const res = resolvePgConnection({ databaseOverride: 'override' });
    assert.equal(res.database, 'override');
    cleanup();
  });

  // 9. ParsedDatabaseUrl content
  await runTest('9. ParsedDatabaseUrl contains all required fields', () => {
    const res = parsePostgresConnectionUrl('postgresql://u:p@host:5432/db?sslmode=require', 'DATABASE_URL');
    assert.ok(res.parsed);
    if (!res.parsed) return;
    assert.equal(res.parsed.sourceEnvVar, 'DATABASE_URL');
    assert.equal(res.parsed.host, 'host');
    assert.equal(res.parsed.port, 5432);
    assert.equal(res.parsed.user, 'u');
    assert.equal(res.parsed.password, 'p');
    assert.equal(res.parsed.database, 'db');
    assert.equal(res.parsed.useSsl, true);
    assert.equal(res.parsed.isSslExplicitlyDisabled, false);
    assert.equal(res.parsed.isPooledEndpoint, false);
    assert.equal(res.parsed.isNeonHost, false);
  });

  // 10. Edge cases: IPv6 in URL and discrete mode
  await runTest('10a. IPv6 address in URL parses correctly', () => {
    const urlRes = parsePostgresConnectionUrl('postgresql://user@[::1]:5432/db', 'DATABASE_URL');
    assert.ok(urlRes.parsed);
    assert.equal(urlRes.parsed.host, '::1');
    assert.equal(urlRes.parsed.port, 5432);
    assert.equal(urlRes.parsed.user, 'user');
  });

  await runTest('10b. IPv6 in SQL_HOST (no brackets) returns correct host and default port', () => {
    const cleanup = overrideEnv({ SQL_HOST: '::1', SQL_PORT: '' });
    const res = parseSqlHostAndPort('::1');
    assert.equal(res.host, '::1');
    assert.equal(res.port, 5432);
    cleanup();
  });

  await runTest('10c. Bracketed IPv6 in SQL_HOST attribute as host only', () => {
    const cleanup = overrideEnv({ SQL_HOST: '[::1]', SQL_PORT: '' });
    const res = parseSqlHostAndPort('[::1]');
    assert.equal(res.host, '::1');
    assert.equal(res.port, 5432);
    cleanup();
  });

  // 11. Placeholder detection
  await runTest('11. isPlaceholderOrEmptyDbValue correctly identifies placeholders', () => {
    assert.equal(isPlaceholderOrEmptyDbValue(''), true);
    assert.equal(isPlaceholderOrEmptyDbValue('   '), true);
    assert.equal(isPlaceholderOrEmptyDbValue('placeholder'), true);
    assert.equal(isPlaceholderOrEmptyDbValue('secret'), true);
    assert.equal(isPlaceholderOrEmptyDbValue('MY_KEY'), false);
    assert.equal(isPlaceholderOrEmptyDbValue('my_gemini_api_key'), true);
    assert.equal(isPlaceholderOrEmptyDbValue('<different>'), true);
  });

  // 12. buildPgPoolOrClientConfig returns correct config
  await runTest('12. buildPgPoolOrClientConfig wraps resolvePgConnection correctly', () => {
    const cleanup = overrideEnv({
      SQL_HOST: '127.0.0.1',
      SQL_PORT: '5432',
      SQL_USER: 'u',
      SQL_PASSWORD: '',
      SQL_DB_NAME: 'd',
      SQL_SSL: 'disable',
    });
    const config = buildPgPoolOrClientConfig({ connectionTimeoutMillis: 5000 });
    assert.equal(config.host, '127.0.0.1');
    assert.equal(config.port, 5432);
    assert.equal(config.user, 'u');
    assert.equal(config.database, 'd');
    assert.equal(config.connectionTimeoutMillis, 5000);
    assert.equal(config.ssl, undefined); // SSL disabled
    cleanup();
  });

  await runTest('13. buildPgPoolOrClientConfig enables SSL when discrete mode enables SSL', () => {
    const cleanup = overrideEnv({ SQL_HOST: 'host', SQL_SSL: 'require' });
    const config = buildPgPoolOrClientConfig();
    assert.ok(config.ssl, 'SSL should be enabled');
    // SSL is set as object, not boolean
    assert.strictEqual(typeof config.ssl, 'object');
    assert.strictEqual((config.ssl as { rejectUnauthorized: boolean }).rejectUnauthorized, true);
    cleanup();
  });

  // 14. URL with special characters in password and database
  await runTest('14. Password and database with special characters', () => {
    const res = parsePostgresConnectionUrl(
      'postgresql://user%26name:p%40ss%2Fword@host/db%2Fwith%2Fslashes?sslmode=require',
      'DATABASE_URL'
    );
    assert.ok(res.parsed);
    assert.equal(res.parsed.user, 'user&name');
    assert.equal(res.parsed.password, 'p@ss/word');
    assert.equal(res.parsed.database, 'db/with/slashes');
  });

  // 15. URL with missing required parts but valid format
  await runTest('15. URL with port as string non-integer', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@host:abc/db', 'DATABASE_URL');
    assert.ok(!res.parsed && res.error);
    assert.equal(res.error, 'DATABASE_URL must be a valid PostgreSQL connection URL');
  });

  // 16. SSL mode precedence: sslmode vs ssl vs SQL_SSL env
  await runTest('16. SSL mode precedence: url sslmode > env SQL_SSL', () => {
    const cleanup = overrideEnv({ SQL_SSL: 'require' });
    const res = parsePostgresConnectionUrl('postgresql://user@host/db?sslmode=disable', 'DATABASE_URL');
    cleanup();
    assert.ok(res.parsed);
    assert.equal(res.parsed.useSsl, false);
    assert.equal(res.parsed.isSslExplicitlyDisabled, true);
  });

  // 17. Pooled endpoint detection with secure note: pgbouncer param case insensitive? It's exact match 'true'.
  await runTest('17. pgbouncer param is case-sensitive', () => {
    const res = parsePostgresConnectionUrl('postgresql://user@host/db?pgbouncer=TRUE', 'DATABASE_URL');
    assert.ok(res.parsed);
    assert.equal(res.parsed.isPooledEndpoint, false); // because it's not exactly 'true'
  });

  // 18. Test that parseSqlHostAndPort handles empty host and port
  await runTest('18. parseSqlHostAndPort handles empty defaults', () => {
    const cleanup = overrideEnv({ SQL_PORT: undefined });
    const res = parseSqlHostAndPort('');
    assert.equal(res.host, '');
    assert.equal(res.port, 5432);
    cleanup();
  });

  await runTest('19. parseSqlHostAndPort handles port from host string with single colon', () => {
    const cleanup = overrideEnv({ SQL_PORT: undefined });
    const res = parseSqlHostAndPort('192.168.1.1:5432');
    assert.equal(res.host, '192.168.1.1');
    assert.equal(res.port, 5432);
    cleanup();
  });

  // 20. Bracketed IPv6 without explicit port defaults to 5432
  await runTest('20. Bracketed IPv6 without explicit port defaults to 5432', () => {
    const cleanup = overrideEnv({ SQL_PORT: undefined });
    const res = parseSqlHostAndPort('[::1]');
    assert.equal(res.host, '::1');
    assert.equal(res.port, 5432);
    cleanup();
  });

  const cleanupTracer = overrideEnv({});

  console.log(`\n=== Tested: ${passedCount} / ${passedCount} ===\n`);
}

main().catch(err => {
  console.error('FAILED:', err);
  process.exit(1);
});
