import { getPool } from '../../database/pool.js';
import { notImplemented } from '../../shared/errors/app-error.js';

// TODO: Cần migration hoặc nguồn học liệu thực trước khi truy vấn nét chữ/lượt luyện.
// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async listStrokeGuides(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('handwriting repository.listStrokeGuides');
    },

    async getStrokeGuide(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('handwriting repository.getStrokeGuide');
    },

    async evaluateHandwriting(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('handwriting repository.evaluateHandwriting');
    },
  };
}
