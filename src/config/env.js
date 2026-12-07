import 'dotenv/config';
import { z } from 'zod';

// Optional per-feature Gemini model; empty → AI_MODEL.
const optionalAiModel = z.union([z.literal(''), z.string().trim().regex(/^[A-Za-z0-9._-]{1,100}$/, 'AI model name')]).default('');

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
  // Reverse proxies in front of the app: empty (none), a hop count such as 1, or trusted addresses/subnets
  // (comma-separated, e.g. loopback,10.0.0.0/8). `true` is refused: it lets any client spoof its IP and
  // bypass the per-IP rate limit.
  TRUST_PROXY: z.string().trim().default('').refine(
    (value) => value.toLowerCase() !== 'true', 'Use a hop count or trusted addresses, not true',
  ).transform((value) => {
    if (!value || value.toLowerCase() === 'false') return false;
    return /^\d+$/.test(value) ? Number(value) : value.split(',').map((x) => x.trim()).filter(Boolean);
  }),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  JWT_SECRET: z.string().default('').refine((value) => !value || Buffer.byteLength(value, 'utf8') >= 32, 'At least 32 bytes'),
  JWT_ISSUER: z.string().min(1).default('learning-language-api'),
  JWT_AUDIENCE: z.string().min(1).default('learning-language-app'),
  GOOGLE_CLIENT_IDS: z.string().default('').transform((value) => value.split(',').map((x) => x.trim()).filter(Boolean)),
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_REDIRECT_URI: z.union([z.literal(''), z.url()]).default(''),
  RESEND_API_KEY: z.string().trim().default(''),
  RESEND_FROM: z.string().trim().default(''),
  PASSWORD_RESET_URL: z.union([z.literal(''), z.url()]).default(''),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(30),
  OCR_BASE_URL: z.union([z.literal(''), z.url()]).default('https://peguiinn-ocr-service.hf.space'),
  OCR_API_KEY: z.string().trim().default(''),
  OCR_PROVIDER: z.enum(['none', 'paddle']).default('paddle'),
  OCR_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(30000),
  AI_PROVIDER: z.enum(['none', 'gemini']).default('none'),
  AI_API_KEY: z.string().trim().default(''),
  AI_MODEL: z.string().trim().regex(/^[A-Za-z0-9._-]{1,100}$/, 'AI model name').default('gemini-3.1-flash-lite'),
  AI_BASE_URL: z.union([z.literal(''), z.url()]).default(''),
  AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(64).max(8192).default(1024),
  CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  CHAT_DAILY_MESSAGE_LIMIT: z.coerce.number().int().min(1).max(10000).default(100),
  ASSESSMENT_AI_GRADING: z.enum(['auto', 'off']).default('auto'),
  // Optional own Gemini key/model for AI grading of assessment writing/speaking; empty → AI_API_KEY / AI_MODEL.
  ASSESSMENT_AI_API_KEY: z.string().trim().default(''),
  ASSESSMENT_AI_MODEL: optionalAiModel,
  SUPABASE_URL: z.union([z.literal(''), z.url()]).default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().trim().default(''),
  PRONUNCIATION_BUCKET: z.string().trim().min(1).max(100).default('pronunciation-audio'),
  PRONUNCIATION_GRADER: z.enum(['none', 'gemini']).default('none'),
  // Optional own Gemini key/model for pronunciation grading; empty → AI_API_KEY / AI_MODEL.
  PRONUNCIATION_AI_API_KEY: z.string().trim().default(''),
  PRONUNCIATION_AI_MODEL: optionalAiModel,
  PRONUNCIATION_WORKER_INTERVAL_MS: z.coerce.number().int().min(1000).max(600000).default(5000),
  PRONUNCIATION_WORKER_BATCH: z.coerce.number().int().min(1).max(20).default(5),
  PRONUNCIATION_WORKER_LEASE_SECONDS: z.coerce.number().int().min(30).max(900).default(120),
  PUSH_PROVIDER: z.enum(['none', 'fcm']).default('none'),
  FCM_PROJECT_ID: z.string().trim().regex(/^[a-z0-9-]*$/, 'Firebase project ID').default(''),
  FCM_CLIENT_EMAIL: z.string().trim().default(''),
  FCM_PRIVATE_KEY: z.string().trim().default(''),
  NOTIFICATION_WORKER_INTERVAL_MS: z.coerce.number().int().min(1000).max(600000).default(15000),
  NOTIFICATION_WORKER_BATCH: z.coerce.number().int().min(1).max(500).default(50),
  NOTIFICATION_WORKER_LEASE_SECONDS: z.coerce.number().int().min(30).max(900).default(60),
  STAGING_SCHEDULER_SECRET: z.union([z.literal(''), z.string().regex(/^[0-9a-f]{64}$/)]).default(''),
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
  for (const key of ['GOOGLE_REDIRECT_URI', 'PASSWORD_RESET_URL']) {
    if (!result.data[key]) continue;
    const url = new URL(result.data[key]);
    const androidReset = key === 'PASSWORD_RESET_URL' && result.data[key] === 'learninglanguage://auth/reset-password';
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!androidReset && url.protocol !== 'https:' && !(url.protocol === 'http:' && local && result.data.NODE_ENV !== 'production')) {
      throw new Error(`Invalid environment variables: ${key} must use HTTPS, or HTTP localhost in development.`);
    }
  }
  // The service role key travels in every Storage request; never send it over plain HTTP.
  if (result.data.SUPABASE_URL) {
    const url = new URL(result.data.SUPABASE_URL);
    if (url.protocol !== 'https:') throw new Error('Invalid environment variables: SUPABASE_URL must use HTTPS.');
    // The adapter appends /storage/v1 itself; a pasted /rest/v1 or dashboard path breaks every Storage call.
    if (url.pathname.replace(/\/+$/, '') || url.search || url.hash) {
      throw new Error('Invalid environment variables: SUPABASE_URL must be the project URL only, e.g. https://<ref>.supabase.co');
    }
  }
  if (result.data.OCR_BASE_URL) {
    const url = new URL(result.data.OCR_BASE_URL);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('Invalid environment variables: OCR_BASE_URL must be an HTTPS origin.');
    }
  }
  if (result.data.AI_BASE_URL) {
    const url = new URL(result.data.AI_BASE_URL);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('Invalid environment variables: AI_BASE_URL must be an HTTPS origin.');
    }
  }
  if (result.data.AI_PROVIDER === 'gemini' && !result.data.AI_API_KEY) {
    throw new Error('Invalid environment variables: AI_PROVIDER=gemini needs AI_API_KEY.');
  }
  // The pronunciation worker uses its own Gemini key, or the shared AI_* settings of the chatbot.
  if (result.data.PRONUNCIATION_GRADER === 'gemini' && !result.data.PRONUNCIATION_AI_API_KEY
    && result.data.AI_PROVIDER !== 'gemini') {
    throw new Error('Invalid environment variables: PRONUNCIATION_GRADER=gemini needs PRONUNCIATION_AI_API_KEY, or AI_PROVIDER=gemini and AI_API_KEY.');
  }
  if (result.data.PUSH_PROVIDER === 'fcm'
    && (!result.data.FCM_PROJECT_ID || !result.data.FCM_CLIENT_EMAIL || !result.data.FCM_PRIVATE_KEY)) {
    throw new Error('Invalid environment variables: PUSH_PROVIDER=fcm needs FCM_PROJECT_ID, FCM_CLIENT_EMAIL and FCM_PRIVATE_KEY.');
  }
  return result.data;
}

export const env = parseEnv(process.env);
