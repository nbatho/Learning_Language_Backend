import { AppError } from '../shared/errors/app-error.js';
import { logger } from '../shared/logger.js';

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  let known = error instanceof AppError ? error : undefined;
  if (error.type === 'entity.parse.failed') known = new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  if (error.type === 'entity.too.large') known = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  if (!known) logger.error('unhandled_request_error', { requestId: res.locals.requestId });
  return res.status(known?.status ?? 500).json({
    error: {
      code: known?.code ?? 'INTERNAL_ERROR',
      message: known?.message ?? 'An unexpected error occurred.',
      ...(known?.details ? { details: known.details } : {}),
    },
    requestId: res.locals.requestId,
  });
}
