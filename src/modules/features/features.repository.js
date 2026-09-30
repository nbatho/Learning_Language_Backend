import { getPool } from '../../database/pool.js';
import { notImplemented } from '../../shared/errors/app-error.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async getAvailableFeatures(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('features repository.getAvailableFeatures');
    },
    async updateLanguageFeatures(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('features repository.updateLanguageFeatures');
    },
    async updateCourseFeatures(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('features repository.updateCourseFeatures');
    },
  };
}
