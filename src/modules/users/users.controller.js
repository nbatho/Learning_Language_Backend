import { sendData } from '../../shared/http/respond.js';
import * as service from './users.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from users.contract.js (see src/routes/build-router.js).

// GET /api/v2/users/me — Hồ sơ người dùng
export async function getProfile(req, res) {
  const result = await service.getProfile({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// PATCH /api/v2/users/me — Cập nhật hồ sơ
export async function updateProfile(req, res) {
  const result = await service.updateProfile({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// PATCH /api/v2/users/me/preferences — Cập nhật tùy chọn học
export async function updatePreferences(req, res) {
  const result = await service.updatePreferences({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/users/roles — Danh sách vai trò
export async function listRoles(req, res) {
  const result = await service.listRoles({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/users/roles — Gán vai trò
export async function assignRole(req, res) {
  const result = await service.assignRole({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// DELETE /api/v2/users/roles/:role — Thu hồi vai trò
export async function revokeRole(req, res) {
  const result = await service.revokeRole({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// DELETE /api/v2/users/me — Xóa tài khoản (xác nhận bằng mật khẩu hoặc Google ID token)
export async function deleteAccount(req, res) {
  const result = await service.deleteAccount({ user: req.user, input: req.validated });
  return sendData(res, result);
}
