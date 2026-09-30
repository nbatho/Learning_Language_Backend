import * as controller from './notifications.controller.js';
import { requestSchemas } from './notifications.validation.js';
import { buildModuleRouter } from '../../routes/build-module-router.js';

export function createNotificationsRouter(verifyAccessToken) {
  return buildModuleRouter('notifications', controller, requestSchemas, verifyAccessToken);
}

// Tùy chọn, token thiết bị, outbox nhắc học, quiet hours, chống trùng và hủy nhắc.
// Route, validation và quyền được khai báo tại src/routes/contracts.js.
