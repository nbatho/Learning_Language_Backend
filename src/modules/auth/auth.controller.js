import * as service from './auth.service.js';
import * as authExtensions from '../../shared/auth.js';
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

export async function googleLogin(req, res) {
  const result = await authExtensions.googleLogin({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function linkGoogle(req, res) {
  const result = await authExtensions.linkGoogle({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function googleAuthorize(req, res) {
  const result = await authExtensions.googleAuthorize({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function googleCallback(req, res) {
  const result = await authExtensions.googleCallback({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function requestOtp(req, res) {
  const result = await authExtensions.requestOtp({ user: req.user, input: req.validated });
  return sendData(res, result);
}
