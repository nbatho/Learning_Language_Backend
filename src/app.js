import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { fileURLToPath } from 'node:url';
import { curriculumAudioMount, currentCurriculumAudioUrl } from './shared/curriculum-audio.js';
import { env } from './config/env.js';
import { AppError } from './shared/errors/app-error.js';
import { requestContext } from './middlewares/request-context.js';
import { errorHandler } from './middlewares/error-handler.js';
import { notFound } from './middlewares/not-found.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createApiRouter } from './routes/index.js';
import { mountSwagger } from './routes/swagger.js';
import { createAuthContext, runWithAuthContext, verifyAccessToken as verifyAuthAccessToken } from './modules/auth/auth.helpers.js';
import { runWithPool } from './database/pool.js';
import { createStorage, runWithStorage } from './integrations/storage.js';
import { createOcrClient } from './integrations/ocr-client.js';
import { createAiClient, createFeatureAiClient } from './integrations/ai-client.js';
import { createStagingJobsRouter, stagingJobsPath } from './routes/staging-jobs.js';

export function createApp({
  config = env, healthRepository, verifyAccessToken, pool, google, mailer, storage = createStorage(config),
  scanOcrImage = createOcrClient(config), aiClient = createAiClient(config),
  // Assessment grading uses its own key/model when set, otherwise the chatbot client.
  assessmentAiClient = config.ASSESSMENT_AI_API_KEY || config.ASSESSMENT_AI_MODEL
    ? createFeatureAiClient(config, { apiKey: config.ASSESSMENT_AI_API_KEY, model: config.ASSESSMENT_AI_MODEL })
    : aiClient,
} = {}) {
  const authContext = createAuthContext({ config, google, mailer });
  const app = express();
  app.locals.scanOcrImage = scanOcrImage;
  app.locals.aiClient = aiClient;
  app.locals.assessmentAiClient = assessmentAiClient;
  app.locals.chatDailyLimit = config.CHAT_DAILY_MESSAGE_LIMIT;
  app.locals.assessmentAiGrading = config.ASSESSMENT_AI_GRADING;
  app.disable('x-powered-by');
  // Behind a reverse proxy (Render, Nginx...) req.ip is the proxy's address unless the proxy is trusted;
  // the per-IP rate limits would then count every user together. TRUST_PROXY must match the real topology.
  if (config.TRUST_PROXY) app.set('trust proxy', config.TRUST_PROXY);
  app.use(requestContext);
  app.use(helmet());
  app.use(cors({
    credentials: true,
    origin(origin, callback) {
      // Reflect the request origin so wildcard mode also supports credentials.
      if (!origin || config.CORS_ORIGINS.includes('*') || config.CORS_ORIGINS.includes(origin)) return callback(null, true);
      return callback(new AppError(403, 'Browser origin is not allowed.'));
    },
    exposedHeaders: ['X-Request-Id'],
  }));
  app.use('/api', rateLimit({
    windowMs: config.RATE_LIMIT_WINDOW_MS,
    limit: config.RATE_LIMIT_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler(req, res, next) {
      next(new AppError(429, 'Too many requests. Please try again later.'));
    },
  }));
  app.use(express.json({ limit: '1mb' }));
  app.use(['/api/v2/auth', '/api/v2/users', '/api/v2/chat'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/v2/auth', rateLimit({
    windowMs: 15 * 60 * 1000, limit: config.AUTH_RATE_LIMIT_MAX,
    standardHeaders: 'draft-8', legacyHeaders: false,
    handler(req, res, next) { next(new AppError(429, 'Too many authentication requests. Please try again later.')); },
  }));
  app.use('/api/v2/chat', rateLimit({
    windowMs: config.CHAT_RATE_LIMIT_WINDOW_MS, limit: config.CHAT_RATE_LIMIT_MAX,
    standardHeaders: 'draft-8', legacyHeaders: false,
    handler(req, res, next) { next(new AppError(429, 'Too many chat requests. Please try again later.')); },
  }));
  app.use('/health', createHealthRouter(healthRepository));
  if (config.STAGING_SCHEDULER_SECRET) {
    app.use(stagingJobsPath, createStagingJobsRouter({ config, pool, storage }));
  }
  app.use(curriculumAudioMount, (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const previous = curriculumAudioMount + req.url;
    const current = currentCurriculumAudioUrl(previous);
    if (current === previous) return next();
    // Bookmarked and cached API responses can still point to the previous voice.
    return res.set('Cache-Control', 'no-store').redirect(307, current);
  });
  app.use(curriculumAudioMount, express.static(fileURLToPath(new URL('../data/curriculum/foundation/audio/', import.meta.url)), {
    index: false, redirect: false, immutable: true, maxAge: '1y',
  }));
  mountSwagger(app);
  app.use('/api/v2', (req, res, next) =>
    runWithAuthContext(authContext, () => runWithPool(pool, () => runWithStorage(storage, next))));
  app.use('/api/v2', createApiRouter(verifyAccessToken ?? verifyAuthAccessToken));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
