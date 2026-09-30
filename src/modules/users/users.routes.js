import * as controller from './users.controller.js';
import { requestSchemas } from './users.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createUsersRouter(verifyAccessToken) {
  return buildModuleRouter('users', controller, requestSchemas, verifyAccessToken);
}

// Hồ sơ, tùy chọn cá nhân và vai trò. Luôn lấy userId từ token đã xác minh.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
