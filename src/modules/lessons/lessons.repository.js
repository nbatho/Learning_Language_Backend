import { getPool } from '../../database/pool.js';
import { notImplemented } from '../../shared/errors/app-error.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async listLessons(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('lessons repository.listLessons');
    },
    async getLesson(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('lessons repository.getLesson');
    },
    async getLessonProgress(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('lessons repository.getLessonProgress');
    },
    async checkLessonAccess(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('lessons repository.checkLessonAccess');
    },
    async publishLesson(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('lessons repository.publishLesson');
    },
  };
}
