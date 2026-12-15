import { defineConfig } from 'drizzle-kit';
import * as dotenv from 'dotenv';
import {
  parsePostgresConnectionUrl,
  selectDatabaseUrlFromEnv,
} from './connectionConfig.ts';

dotenv.config();

const selectedUrl = selectDatabaseUrlFromEnv(process.env, { preferUnpooled: true });

let dbCredentials: {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: boolean | { rejectUnauthorized: boolean };
};

if (selectedUrl) {
  const { parsed, error } = parsePostgresConnectionUrl(selectedUrl.rawUrl, selectedUrl.key);
  if (!parsed) {
    throw new Error(error || `Invalid PostgreSQL URL in ${selectedUrl.key}`);
  }
  dbCredentials = {
    host: parsed.host,
    port: parsed.port,
    user: parsed.user,
    password: parsed.password,
    database: parsed.database,
    ssl: parsed.useSsl ? { rejectUnauthorized: true } : false,
  };
} else {
  const sqlHost = process.env.SQL_HOST;
  const sqlDbName = process.env.SQL_DB_NAME;
  const user = process.env.SQL_ADMIN_USER || process.env.SQL_USER;
  const password = process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD;

  if (!sqlHost) {
    throw new Error('DATABASE_URL or SQL_HOST must be set in environment variables.');
  }
  if (!sqlDbName) {
    throw new Error('DATABASE_URL or SQL_DB_NAME must be set in environment variables.');
  }
  if (!user) {
    throw new Error('DATABASE_URL or SQL_ADMIN_USER must be set in environment variables.');
  }
  if (!password) {
    throw new Error('DATABASE_URL or SQL_ADMIN_PASSWORD must be set in environment variables.');
  }

  const rawSsl = (process.env.SQL_SSL || 'disable').trim().toLowerCase();
  const useSsl = !sqlHost.startsWith('/') && (rawSsl === 'require' || rawSsl === 'true');

  dbCredentials = {
    host: sqlHost,
    port: Number(process.env.SQL_PORT || '5432'),
    user,
    password,
    database: sqlDbName,
    ssl: useSsl ? { rejectUnauthorized: true } : false,
  };
}

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['public'],
  dbCredentials,
  verbose: true,
});

