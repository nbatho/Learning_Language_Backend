import * as controller from './planner.controller.js';
import { requestSchemas } from './planner.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createPlannerRouter(verifyAccessToken) {
  return buildModuleRouter('planner', controller, requestSchemas, verifyAccessToken);
}

// Mục tiêu, múi giờ, khung rảnh, lập lịch nhiệm vụ, dời buổi và tạm dừng.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
