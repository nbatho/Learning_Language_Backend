import { AppError } from '../shared/errors/app-error.js';

export function validate(schema) {
  return (req, res, next) => {
    const result = schema.safeParse({ body: req.body, params: req.params, query: req.query });
    if (!result.success) {
      return next(new AppError(422, 'VALIDATION_ERROR', 'Invalid request data.',
        result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message })),
      ));
    }
    // Express 5 req.query is read-only; use a separate validated object.
    req.validated = result.data;
    next();
  };
}
