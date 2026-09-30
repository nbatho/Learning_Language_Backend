import * as controller from './games.controller.js';
import { requestSchemas } from './games.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createGamesRouter(verifyAccessToken) {
  return buildModuleRouter('games', controller, requestSchemas, verifyAccessToken);
}

// Phiên ghép từ/trắc nghiệm nhanh; server kiểm soát thời gian, đáp án và điểm.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
