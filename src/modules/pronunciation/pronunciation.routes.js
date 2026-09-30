import * as controller from './pronunciation.controller.js';
import { requestSchemas } from './pronunciation.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createPronunciationRouter(verifyAccessToken) {
  return buildModuleRouter('pronunciation', controller, requestSchemas, verifyAccessToken);
}

// Câu mẫu, audio đã xác nhận, tác vụ đánh giá phát âm, trạng thái, phản hồi và lịch sử.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
