import * as controller from './practice.controller.js';
import { requestSchemas } from './practice.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createPracticeRouter(verifyAccessToken) {
  return buildModuleRouter('practice', controller, requestSchemas, verifyAccessToken);
}

// Đề và hướng dẫn tự luyện Writing/Speaking; ghi nhận đã luyện, không tự tạo điểm.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
