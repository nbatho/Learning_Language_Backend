import { readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import { env } from '../config/env.js';
import { AppError } from '../shared/errors/app-error.js';
import { logger } from '../shared/logger.js';

let pool;
const poolContext = new AsyncLocalStorage();

export function runWithPool(instance, work) {
  return poolContext.run(instance, work);
}

export function buildPoolOptions(config) {
  if (!config.DATABASE_URL && !config.DB_HOST) {
    throw new AppError(503, 'DATABASE_NOT_CONFIGURED', 'Database connection is not configured.');
  }
  let connection;
  if (config.DATABASE_URL) {
    const url = new URL(config.DATABASE_URL);
    // Centralize TLS in DB_SSL/DB_SSL_CA_PATH; URL flags must not override verification.
    for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'ssl', 'uselibpqcompat']) {
      url.searchParams.delete(key);
    }
    connection = { connectionString: url.toString() };
  } else {
    // Separate fields accept the literal password; URL encoding is unnecessary.
    connection = {
      host: config.DB_HOST,
      port: Number(config.DB_PORT),
      database: config.DB_NAME,
      user: config.DB_USER,
      password: config.DB_PASSWORD,
    };
  }
  return {
    ...connection,
    max: config.DB_POOL_MAX,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 10000,
    ssl: config.DB_SSL ? {
      rejectUnauthorized: true,
      ...(config.DB_SSL_CA_PATH ? { ca: readFileSync(config.DB_SSL_CA_PATH, 'utf8') } : {}),
    } : false,
  };
}

export function getPool() {
  const scopedPool = poolContext.getStore();
  if (scopedPool !== undefined) return typeof scopedPool === 'function' ? scopedPool() : scopedPool;
  if (!pool) {
    pool = new pg.Pool(buildPoolOptions(env));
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
