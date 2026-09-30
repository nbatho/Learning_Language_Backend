import * as controller from './reviews.controller.js';
import { requestSchemas } from './reviews.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createReviewsRouter(verifyAccessToken) {
  return buildModuleRouter('reviews', controller, requestSchemas, verifyAccessToken);
}

// Flashcard và SRS: thẻ đến hạn, mức nhớ, lịch ôn, chống ghi trùng.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
