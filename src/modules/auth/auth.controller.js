import * as service from './auth.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function register(req, res) {
  const result = await service.register({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function verifyOtp(req, res) {
  const result = await service.verifyOtp({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function login(req, res) {
  const result = await service.login({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function refreshToken(req, res) {
  const result = await service.refreshToken({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function logout(req, res) {
  const result = await service.logout({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function requestPasswordReset(req, res) {
  const result = await service.requestPasswordReset({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function resetPassword(req, res) {
  const result = await service.resetPassword({ user: req.user, input: req.validated });
  return sendData(res, result);
}
