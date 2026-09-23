import { readFileSync } from 'node:fs';
import pg from 'pg';
import { env } from '../config/env.js';
import { AppError } from '../shared/errors/app-error.js';
import { logger } from '../shared/logger.js';

let pool;

export function getPool() {
  if (!env.DATABASE_URL) {
    throw new AppError(503, 'DATABASE_NOT_CONFIGURED', 'Database connection is not configured.');
  }
  if (!pool) {
    const url = new URL(env.DATABASE_URL);
    // Centralize TLS in DB_SSL/DB_SSL_CA_PATH; URL flags must not override verification.
    for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl', 'uselibpqcompat']) {
      url.searchParams.delete(key);
    }
    pool = new pg.Pool({
      connectionString: url.toString(),
      max: env.DB_POOL_MAX,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 10000,
      ssl: env.DB_SSL ? {
        rejectUnauthorized: true,
        ...(env.DB_SSL_CA_PATH ? { ca: readFileSync(env.DB_SSL_CA_PATH, 'utf8') } : {}),
      } : false,
    });
    pool.on('error', () => logger.error('database_idle_connection_error'));
  }
  return pool;
}

export async function checkDatabase() {
  await getPool().query('SELECT 1');
}

export async function closeDatabase() {
  if (pool) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}
