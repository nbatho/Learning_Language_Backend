import { notImplemented } from '../../shared/errors/app-error.js';

// Mã feature nằm trong feature-catalog.js; trạng thái nằm trong language.capabilities/course.feature_flags.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Tính chức năng khả dụng từ language và course flags.
export async function getAvailableFeatures({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('features.getAvailableFeatures');
}

// Cập nhật cấu hình chức năng của ngôn ngữ với quyền quản trị.
export async function updateLanguageFeatures({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('features.updateLanguageFeatures');
}

// Cập nhật feature flags của khóa học với quyền quản trị.
export async function updateCourseFeatures({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('features.updateCourseFeatures');
}
