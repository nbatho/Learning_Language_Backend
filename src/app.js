import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { env } from './config/env.js';
import { AppError } from './shared/errors/app-error.js';
import { requestContext } from './middlewares/request-context.js';
import { errorHandler } from './middlewares/error-handler.js';
import { notFound } from './middlewares/not-found.js';
import { createHealthRouter } from './modules/health/health.routes.js';
import { createApiRouter } from './routes/index.js';
import { mountSwagger } from './routes/swagger.js';

export function createApp({ config = env, healthRepository, verifyAccessToken } = {}) {
  const app = express();
  app.disable('x-powered-by');
  // Set trust proxy only after confirming the deployment proxy topology.
  app.use(requestContext);
  app.use(helmet());
  app.use(cors({
    origin(origin, callback) {
      if (!origin || config.CORS_ORIGINS.includes(origin)) return callback(null, true);
      return callback(new AppError(403, 'ORIGIN_NOT_ALLOWED', 'Browser origin is not allowed.'));
    },
    exposedHeaders: ['X-Request-Id'],
  }));
  app.use('/api', rateLimit({
    windowMs: config.RATE_LIMIT_WINDOW_MS,
    limit: config.RATE_LIMIT_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler(req, res, next) {
      next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Please try again later.'));
    },
  }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/health', createHealthRouter(healthRepository));
  mountSwagger(app);
  app.use('/api/v2', createApiRouter(verifyAccessToken));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
