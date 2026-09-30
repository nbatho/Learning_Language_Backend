import * as controller from './features.controller.js';
import { requestSchemas } from './features.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createFeaturesRouter(verifyAccessToken) {
  return buildModuleRouter('features', controller, requestSchemas, verifyAccessToken);
}

// Danh mục chức năng, chức năng theo ngôn ngữ và bật/tắt theo khóa học.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
