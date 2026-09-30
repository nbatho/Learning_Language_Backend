import * as service from './users.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function getProfile(req, res) {
  const result = await service.getProfile({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function updateProfile(req, res) {
  const result = await service.updateProfile({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function updatePreferences(req, res) {
  const result = await service.updatePreferences({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listRoles(req, res) {
  const result = await service.listRoles({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function assignRole(req, res) {
  const result = await service.assignRole({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function revokeRole(req, res) {
  const result = await service.revokeRole({ user: req.user, input: req.validated });
  return sendData(res, result);
}
