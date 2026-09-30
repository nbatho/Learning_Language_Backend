import * as controller from './exercises.controller.js';
import { requestSchemas } from './exercises.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createExercisesRouter(verifyAccessToken) {
  return buildModuleRouter('exercises', controller, requestSchemas, verifyAccessToken);
}

// Nhận đáp án, chấm khách quan, lời giải; lưu attempt và tiến độ trong cùng transaction.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
