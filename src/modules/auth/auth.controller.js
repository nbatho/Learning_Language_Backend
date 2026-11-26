import { sendData } from '../../shared/http/respond.js';
import { getAuthContext } from './auth.helpers.js';
import * as service from './auth.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from auth.contract.js (see src/routes/build-router.js).

const STATE_COOKIE = 'learning_google_state';

// Config comes from the app's auth context so tests and production can differ.
function stateCookieOptions() {
  const { config } = getAuthContext();
  return {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api/v2/auth/google/callback',
  };
}

function readStateCookie(header = '') {
  const cookie = header
    .split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${STATE_COOKIE}=`));
  if (!cookie) return undefined;
  try {
    const state = decodeURIComponent(cookie.slice(STATE_COOKIE.length + 1));
    return /^[A-Za-z0-9_-]{64}$/.test(state) ? state : undefined;
  } catch {
    return undefined;
  }
}

// POST /api/v2/auth/register — Đăng ký tài khoản và gửi OTP email
export async function register(req, res) {
  const result = await service.register({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/otp/request — Gửi lại mã OTP email
export async function requestOtp(req, res) {
  const result = await service.requestOtp({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/otp/verify — Xác minh mã OTP
export async function verifyOtp(req, res) {
  const result = await service.verifyOtp({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/login — Đăng nhập và cấp phiên JWT
export async function login(req, res) {
  const result = await service.login({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/google — Đăng nhập bằng Google ID token đã xác minh
export async function googleLogin(req, res) {
  const result = await service.googleLogin({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/google/link — Liên kết Google với tài khoản đang đăng nhập
export async function linkGoogle(req, res) {
  const result = await service.linkGoogle({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/auth/google/authorize — Chuyển tới Google OAuth 2.0 với PKCE
// Lưu state vào cookie HttpOnly rồi redirect; callback so sánh state với cookie này.
export async function googleAuthorize(req, res) {
  const { state, authorizationUrl } = await service.googleAuthorize({ user: req.user, input: req.validated });
  res.cookie(STATE_COOKIE, state, { ...stateCookieOptions(), maxAge: 10 * 60 * 1000 });
  return res.redirect(302, authorizationUrl);
}

// GET /api/v2/auth/google/callback — Nhận authorization code và cấp phiên JWT
// Cookie state chỉ dùng một lần: luôn xóa trước khi gọi service, kể cả khi đăng nhập thất bại.
export async function googleCallback(req, res) {
  const oauthState = readStateCookie(req.get('cookie'));
  res.clearCookie(STATE_COOKIE, stateCookieOptions());
  const result = await service.googleCallback({ user: req.user, input: { ...req.validated, oauthState } });
  return sendData(res, result);
}

// POST /api/v2/auth/token/refresh — Làm mới access token
export async function refreshToken(req, res) {
  const result = await service.refreshToken({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/logout — Đăng xuất
export async function logout(req, res) {
  const result = await service.logout({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/logout-all — Đăng xuất khỏi mọi thiết bị
export async function logoutAll(req, res) {
  const result = await service.logoutAll({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/password/change — Đổi mật khẩu khi đang đăng nhập
export async function changePassword(req, res) {
  const result = await service.changePassword({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/password/reset-request — Yêu cầu đặt lại mật khẩu
export async function requestPasswordReset(req, res) {
  const result = await service.requestPasswordReset({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/auth/password/reset — Đặt lại mật khẩu và thu hồi các phiên
export async function resetPassword(req, res) {
  const result = await service.resetPassword({ user: req.user, input: req.validated });
  return sendData(res, result);
}
