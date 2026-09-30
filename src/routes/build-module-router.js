import { Router } from 'express';
import { authenticate, authorize } from '../middlewares/authenticate.js';
import { validate } from '../middlewares/validate.js';
import { contracts } from './contracts.js';

export function buildModuleRouter(moduleName, controller, requestSchemas, verifyAccessToken) {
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
    middleware.push(validate(schema), handler);
    router[contract.method](contract.path, ...middleware);
  }
  return router;
}
