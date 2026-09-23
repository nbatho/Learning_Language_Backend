import { AppError } from '../../shared/errors/app-error.js';
import { healthRepository } from './health.repository.js';

export function createHealthService(repository = healthRepository) {
  return {
    live() { return { status: 'ok' }; },
    async ready() {
      try { await repository.checkDatabase(); }
      catch { throw new AppError(503, 'DATABASE_UNAVAILABLE', 'Database is not ready.'); }
      return { status: 'ready', database: 'up' };
    },
  };
}
