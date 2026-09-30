import * as controller from './handwriting.controller.js';
import { requestSchemas } from './handwriting.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createHandwritingRouter(verifyAccessToken) {
  return buildModuleRouter('handwriting', controller, requestSchemas, verifyAccessToken);
}

// Mẫu chữ Hán, thứ tự nét, liên kết chữ–từ–bài tập và lượt luyện; kiểm tra feature của khóa.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
