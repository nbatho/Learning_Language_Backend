import { getPool } from '../../database/pool.js';
import { notImplemented } from '../../shared/errors/app-error.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async listAssessments(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.listAssessments');
    },

    async getAssessment(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.getAssessment');
    },

    async listAssignments(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.listAssignments');
    },

    async startAttempt(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.startAttempt');
    },

    async saveResponse(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.saveResponse');
    },

    async submitAttempt(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.submitAttempt');
    },

    async getResult(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.getResult');
    },

    async assignReviewer(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.assignReviewer');
    },

    async submitRubricScore(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.submitRubricScore');
    },

    async requestReview(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      notImplemented('assessments repository.requestReview');
    },
  };
}
