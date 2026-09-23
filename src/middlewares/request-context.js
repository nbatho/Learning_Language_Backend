import { randomUUID } from 'node:crypto';
import { logger } from '../shared/logger.js';

export function requestContext(req, res, next) {
  res.locals.requestId = randomUUID();
  res.setHeader('X-Request-Id', res.locals.requestId);
  const started = performance.now();
  res.on('finish', () => logger.info('http_request', {
    requestId: res.locals.requestId,
    method: req.method,
    // Log a route template, not a URL that might contain personal data or tokens.
    route: req.route?.path ?? 'unmatched',
    status: res.statusCode,
    durationMs: Math.round(performance.now() - started),
  }));
  next();
}
