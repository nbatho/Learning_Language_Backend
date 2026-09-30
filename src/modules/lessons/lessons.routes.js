import * as controller from './lessons.controller.js';
import { requestSchemas } from './lessons.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createLessonsRouter(verifyAccessToken) {
  return buildModuleRouter('lessons', controller, requestSchemas, verifyAccessToken);
}

// Nội dung bài học, học liệu nghe/đọc, điều kiện mở bài và revision.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
