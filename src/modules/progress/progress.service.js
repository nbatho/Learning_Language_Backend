import { notImplemented } from '../../shared/errors/app-error.js';

// Tiến độ theo khóa, phiên học và thống kê tuần/tháng; tách loại kết quả.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Lấy tiến độ khóa học từ view và lượt học.
export async function getCourseProgress({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('progress.getCourseProgress');
}

// Lấy tiến độ bài, kể cả phiên mobile chưa hoàn thành.
export async function getLessonProgress({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('progress.getLessonProgress');
}

// Tổng hợp thống kê theo tuần và múi giờ.
export async function getWeeklyStats({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('progress.getWeeklyStats');
}

// Tổng hợp thống kê theo tháng và múi giờ.
export async function getMonthlyStats({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('progress.getMonthlyStats');
}

// Mở phiên học của người dùng.
export async function startStudySession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('progress.startStudySession');
}

// Cập nhật thời gian hoạt động từ heartbeat.
export async function heartbeatStudySession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('progress.heartbeatStudySession');
}

// Đóng phiên học và chốt thời lượng hợp lệ.
export async function endStudySession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('progress.endStudySession');
}
