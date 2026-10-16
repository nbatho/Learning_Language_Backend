// The API uses one error code per HTTP status. The message says what exactly went wrong;
// clients branch on `status`/`code` only.
export const ERROR_CODES = Object.freeze({
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  422: 'VALIDATION_ERROR',
  429: 'TOO_MANY_REQUESTS',
  500: 'INTERNAL_ERROR',
  501: 'NOT_IMPLEMENTED',
  503: 'SERVICE_UNAVAILABLE',
});

export class AppError extends Error {
  constructor(status, message, details) {
    if (!ERROR_CODES[status]) throw new Error(`Unsupported error status ${status}`);
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = ERROR_CODES[status];
    this.details = details;
  }
}

// Shortcuts for the statuses services use.
export const badRequest = (message) => new AppError(400, message);
export const unauthorized = (message) => new AppError(401, message);
export const forbidden = (message) => new AppError(403, message);
export const notFound = (message) => new AppError(404, message);
export const conflict = (message) => new AppError(409, message);
// `details`: [{ field: 'body.email', message: '...' }]
export const validationError = (message, details) => new AppError(422, message, details);
export const unavailable = (message) => new AppError(503, message);

export function notImplemented(moduleName) {
  throw new AppError(501, moduleName + ' is scaffolded but not implemented.');
}
