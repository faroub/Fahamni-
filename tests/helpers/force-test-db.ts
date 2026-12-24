// Test-only guard: force an isolated PostgreSQL test database before any
// application module or .env file is evaluated. This prevents the suite from
// writing to a development/production database when a local .env sets
// SQL_DB_NAME to a non-test value (e.g. "fahamni").
//
// Import this as the FIRST import in the test file so it runs before
// `dotenv/config` and before the db pool is constructed.
const isTestDb = (d?: unknown): boolean =>
  typeof d === 'string' && d.endsWith('_test') && d.length > '_test'.length;

if (!isTestDb(process.env.SQL_DB_NAME)) {
  // Prefer an explicitly configured test DB, otherwise the conventional name.
  process.env.SQL_DB_NAME = isTestDb(process.env.SQL_DB_NAME_TEST)
    ? process.env.SQL_DB_NAME_TEST
    : 'fahamni_test';
}