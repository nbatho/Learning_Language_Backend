import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/authenticate.js';
import { validate } from '../middlewares/validate.js';
import { contracts } from './contracts.js';

export function buildModuleRouter(moduleName, controller, requestSchemas, verifyAccessToken,
  { beforeHandler = {}, responseHandlers = {} } = {}) {
  const router = Router();
  for (const contract of contracts[moduleName]) {
    const handler = controller[contract.handler];
    if (typeof handler !== 'function') {
      throw new Error(`Missing controller ${moduleName}.${contract.handler}`);
    }
    const schema = requestSchemas[contract.handler];
    if (!schema) throw new Error(`Missing validation schema ${moduleName}.${contract.handler}`);
    const middleware = [];
    if (!contract.public) middleware.push(authenticate(verifyAccessToken));
    if (contract.roles) middleware.push(authorize(...contract.roles));
    middleware.push(validate(schema));
    if (beforeHandler[contract.handler]) middleware.push(beforeHandler[contract.handler]);
    if (contract.status || responseHandlers[contract.handler]) {
      middleware.push((req, res, next) => {
        if (contract.status) res.locals.successStatus = contract.status;
        if (responseHandlers[contract.handler]) res.locals.responseHandler = responseHandlers[contract.handler];
        next();
      });
    }
    middleware.push(handler);
    router[contract.method](contract.path, ...middleware);
  }
  return router;
}
