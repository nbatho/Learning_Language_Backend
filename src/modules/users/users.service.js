import { notImplemented } from '../../shared/errors/app-error.js';

// Hồ sơ, tùy chọn cá nhân và vai trò. Luôn lấy userId từ token đã xác minh.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Lấy hồ sơ của người dùng đã xác thực.
export async function getProfile({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('users.getProfile');
}

// Cập nhật thông tin hồ sơ được phép sửa.
export async function updateProfile({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('users.updateProfile');
}

// Cập nhật tùy chọn cá nhân.
export async function updatePreferences({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('users.updatePreferences');
}

// Liệt kê vai trò theo quyền quản trị.
export async function listRoles({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('users.listRoles');
}

// Gán vai trò và ghi nhật ký kiểm toán.
export async function assignRole({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('users.assignRole');
}

// Thu hồi vai trò và ghi nhật ký kiểm toán.
export async function revokeRole({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('users.revokeRole');
}
