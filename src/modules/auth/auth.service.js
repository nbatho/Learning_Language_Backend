import { notImplemented } from '../../shared/errors/app-error.js';

// Đăng ký, OTP, đăng nhập, refresh token, đăng xuất, khôi phục mật khẩu.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Tạo tài khoản qua auth provider và hồ sơ ứng dụng.
export async function register({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('auth.register');
}

// Xác minh OTP với auth provider.
export async function verifyOtp({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('auth.verifyOtp');
}

// Xác thực thông tin đăng nhập và cấp phiên.
export async function login({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('auth.login');
}

// Làm mới phiên bằng refresh token hợp lệ.
export async function refreshToken({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('auth.refreshToken');
}

// Thu hồi phiên và token thiết bị liên quan.
export async function logout({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('auth.logout');
}

// Gửi yêu cầu khôi phục mật khẩu.
export async function requestPasswordReset({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('auth.requestPasswordReset');
}

// Đặt lại mật khẩu bằng mã xác minh hợp lệ.
export async function resetPassword({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('auth.resetPassword');
}
