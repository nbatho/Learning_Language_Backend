import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/authenticate.js';
import { validate } from '../middlewares/validate.js';
import { compileValidation } from './request-schema.js';

// Mounts every route of a contract: auth → roles → validation → controller[handler](req, res).
// The contract stays the single source of route, roles, validation, success status and OpenAPI.
export function buildRouter({ name, routes, controller }, verifyAccessToken) {
  const router = Router();
  for (const contract of routes) {
    const handler = controller[contract.handler];
    if (typeof handler !== 'function') throw new Error(`Missing controller ${name}.${contract.handler}`);
    const middleware = [];
    if (!contract.public) middleware.push(authenticate(verifyAccessToken));
    if (contract.roles) middleware.push(authorize(...contract.roles));
    middleware.push(validate(compileValidation(contract)));
    if (contract.status) {
      middleware.push((req, res, next) => {
        res.locals.successStatus = contract.status;
        next();
      });
    }
    middleware.push(handler);
    router[contract.method](contract.path, ...middleware);
  }
  return router;
}
