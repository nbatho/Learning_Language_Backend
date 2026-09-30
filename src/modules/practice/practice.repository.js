import { getPool } from '../../database/pool.js';
import { notImplemented } from '../../shared/errors/app-error.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async listWritingPrompts(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('practice repository.listWritingPrompts');
    },

    async listSpeakingPrompts(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('practice repository.listSpeakingPrompts');
    },

    async startPracticeSession(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('practice repository.startPracticeSession');
    },

    async getPracticeSession(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('practice repository.getPracticeSession');
    },

    async abandonPracticeSession(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('practice repository.abandonPracticeSession');
    },

    async recordSelfPractice(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('practice repository.recordSelfPractice');
    },
  };
}
