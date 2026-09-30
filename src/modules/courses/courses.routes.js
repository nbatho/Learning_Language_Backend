import * as controller from './courses.controller.js';
import { requestSchemas } from './courses.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createCoursesRouter(verifyAccessToken) {
  return buildModuleRouter('courses', controller, requestSchemas, verifyAccessToken);
}

// Ngôn ngữ, chương trình, khóa học, mô-đun và enrollment.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
