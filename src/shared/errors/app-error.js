export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function notImplemented(moduleName) {
  throw new AppError(501, 'NOT_IMPLEMENTED', moduleName + ' is scaffolded but not implemented.');
}
