import { notImplemented } from '../../shared/errors/app-error.js';

// Hồ sơ, tùy chọn cá nhân và vai trò. Luôn lấy userId từ token đã xác minh.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('users');
}
