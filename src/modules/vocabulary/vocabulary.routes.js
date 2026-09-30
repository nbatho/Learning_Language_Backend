import * as controller from './vocabulary.controller.js';
import { requestSchemas } from './vocabulary.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createVocabularyRouter(verifyAccessToken) {
  return buildModuleRouter('vocabulary', controller, requestSchemas, verifyAccessToken);
}

// Tra từ Trung/Anh/nghĩa Việt, phiên âm, ví dụ, audio, chủ đề và từ theo chủ đề.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
