import * as controller from './assessments.controller.js';
import { requestSchemas } from './assessments.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createAssessmentsRouter(verifyAccessToken) {
  return buildModuleRouter('assessments', controller, requestSchemas, verifyAccessToken);
}

// Đề, phân công, phiên thi, hạn giờ, tự lưu/nộp bài, rubric, người chấm và yêu cầu xem lại.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
