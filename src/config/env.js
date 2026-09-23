import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().default('').refine(
    (value) => !value || value.startsWith('postgres://') || value.startsWith('postgresql://'), 'Expected a PostgreSQL URL',
  ),
  DB_HOST: z.string().default(''),
  DB_PORT: z.string().default('').refine(
    (value) => !value || (/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535), 'Expected a port from 1 to 65535',
  ),
  DB_NAME: z.string().default(''),
  DB_USER: z.string().default(''),
  DB_PASSWORD: z.string().default(''),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  DB_SSL: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  DB_SSL_CA_PATH: z.string().default(''),
  CORS_ORIGINS: z.string().default('').transform((value) => value.split(',').map((x) => x.trim()).filter(Boolean)),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
});

export function parseEnv(input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    // Report field names only; never include database credentials in logs.
    throw new Error('Invalid environment variables: ' + result.error.issues.map((x) => x.path.join('.')).join(', '));
  }
  const parts = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];
  const setParts = parts.filter((key) => result.data[key] !== '');
  if (setParts.length > 0 && setParts.length < parts.length) {
    throw new Error('Invalid environment variables: ' + parts.filter((key) => result.data[key] === '').join(', '));
  }
  if (result.data.DATABASE_URL && setParts.length) {
    throw new Error('Invalid environment variables: use DATABASE_URL or DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD, not both.');
  }
  return result.data;
}

export const env = parseEnv(process.env);
