import { sendData } from '../../shared/http/respond.js';
import * as service from './notifications.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from notifications.contract.js (see src/routes/build-router.js).

// GET /api/v2/notifications/preferences — Tùy chọn thông báo
export async function getPreferences(req, res) {
  const result = await service.getPreferences({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// PUT /api/v2/notifications/preferences — Cập nhật thông báo
export async function updatePreferences(req, res) {
  const result = await service.updatePreferences({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/notifications/devices — Đăng ký thiết bị
export async function registerDeviceToken(req, res) {
  const result = await service.registerDeviceToken({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// DELETE /api/v2/notifications/devices/:deviceId — Thu hồi thiết bị
export async function revokeDeviceToken(req, res) {
  const result = await service.revokeDeviceToken({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/notifications/events — Lịch sử nhắc học
export async function listEvents(req, res) {
  const result = await service.listEvents({ user: req.user, input: req.validated });
  return sendData(res, result);
}
