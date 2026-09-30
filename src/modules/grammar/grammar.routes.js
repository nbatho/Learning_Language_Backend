import * as controller from './grammar.controller.js';
import { requestSchemas } from './grammar.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createGrammarRouter(verifyAccessToken) {
  return buildModuleRouter('grammar', controller, requestSchemas, verifyAccessToken);
}

// Điểm ngữ pháp theo ngôn ngữ/độ khó, ví dụ, bài tập và luyện lại câu sai.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
