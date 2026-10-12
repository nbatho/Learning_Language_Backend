import * as controller from './handwriting.controller.js';
import { requestSchemas } from './handwriting.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createHandwritingRouter(verifyAccessToken) {
  return buildModuleRouter('handwriting', controller, requestSchemas, verifyAccessToken);
}

// Chỉ hướng dẫn 214 bộ thủ tiếng Trung; không mở route nộp/chấm nét viết.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
