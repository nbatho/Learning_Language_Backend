import * as controller from './auth.controller.js';
import { requestSchemas } from './auth.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createAuthRouter(verifyAccessToken) {
  return buildModuleRouter('auth', controller, requestSchemas, verifyAccessToken);
}

// Đăng ký, OTP, đăng nhập, refresh token, đăng xuất, khôi phục mật khẩu.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
