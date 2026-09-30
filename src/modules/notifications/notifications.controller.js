import * as service from './notifications.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function getPreferences(req, res) {
  const result = await service.getPreferences({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function updatePreferences(req, res) {
  const result = await service.updatePreferences({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function registerDeviceToken(req, res) {
  const result = await service.registerDeviceToken({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function revokeDeviceToken(req, res) {
  const result = await service.revokeDeviceToken({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listEvents(req, res) {
  const result = await service.listEvents({ user: req.user, input: req.validated });
  return sendData(res, result);
}
