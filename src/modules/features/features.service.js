import { notImplemented } from '../../shared/errors/app-error.js';

// Mã feature nằm trong feature-catalog.js; trạng thái nằm trong language.capabilities/course.feature_flags.
// Tính chức năng khả dụng từ language và course flags.
export async function getAvailableFeatures({ user, input } = {}) {
  notImplemented('features.getAvailableFeatures');
}

// Cập nhật cấu hình chức năng của ngôn ngữ với quyền quản trị.
export async function updateLanguageFeatures({ user, input } = {}) {
  notImplemented('features.updateLanguageFeatures');
}

// Cập nhật feature flags của khóa học với quyền quản trị.
export async function updateCourseFeatures({ user, input } = {}) {
  notImplemented('features.updateCourseFeatures');
}
