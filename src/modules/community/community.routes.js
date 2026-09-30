import * as controller from './community.controller.js';
import { requestSchemas } from './community.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createCommunityRouter(verifyAccessToken) {
  return buildModuleRouter('community', controller, requestSchemas, verifyAccessToken);
}

// Nhóm, thành viên, bài đăng, bình luận, báo cáo và nhật ký kiểm duyệt.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
