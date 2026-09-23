import { notImplemented } from '../../shared/errors/app-error.js';

// Đăng ký, OTP, đăng nhập, refresh token, đăng xuất, khôi phục mật khẩu.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('auth');
}
