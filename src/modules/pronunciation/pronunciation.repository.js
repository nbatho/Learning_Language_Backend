import { getPool } from '../../database/pool.js';
import { notImplemented } from '../../shared/errors/app-error.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async listTasks(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('pronunciation repository.listTasks');
    },

    async getTask(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('pronunciation repository.getTask');
    },

    async createAttempt(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('pronunciation repository.createAttempt');
    },

    async getAttempt(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('pronunciation repository.getAttempt');
    },

    async listAttempts(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('pronunciation repository.listAttempts');
    },

    async saveEvaluation(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('pronunciation repository.saveEvaluation');
    },
  };
}
