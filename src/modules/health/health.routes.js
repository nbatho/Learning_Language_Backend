import { Router } from 'express';
import { createHealthService } from './health.service.js';
import { createHealthController } from './health.controller.js';

export function createHealthRouter(repository) {
  const router = Router();
  const controller = createHealthController(createHealthService(repository));
  router.get('/', controller.live);
  router.get('/ready', controller.ready);
  return router;
}
