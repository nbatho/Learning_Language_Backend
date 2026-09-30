import * as controller from './progress.controller.js';
import { requestSchemas } from './progress.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createProgressRouter(verifyAccessToken) {
  return buildModuleRouter('progress', controller, requestSchemas, verifyAccessToken);
}

// Tiến độ theo khóa, phiên học và thống kê tuần/tháng; tách loại kết quả.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
