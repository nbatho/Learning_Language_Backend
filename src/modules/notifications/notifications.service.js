import { notImplemented } from '../../shared/errors/app-error.js';

// Tùy chọn, token thiết bị, outbox nhắc học, quiet hours, chống trùng và hủy nhắc.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Lấy tùy chọn thông báo và giờ yên lặng.
export async function getPreferences({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('notifications.getPreferences');
}

// Cập nhật tùy chọn thông báo.
export async function updatePreferences({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('notifications.updatePreferences');
}

// Đăng ký token thiết bị cho người dùng đã xác thực.
export async function registerDeviceToken({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('notifications.registerDeviceToken');
}

// Thu hồi token thiết bị.
export async function revokeDeviceToken({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('notifications.revokeDeviceToken');
}

// Liệt kê lịch sử sự kiện nhắc học.
export async function listEvents({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('notifications.listEvents');
}

// Tạo outbox nhắc học chống trùng.
export async function queueReminder({ input } = {}) {
  // TODO: Gọi nội bộ trong transaction đổi lịch; kiểm tra trạng thái và event key.
  notImplemented('notifications.queueReminder');
}

// Claim delivery cho worker có thời hạn.
export async function claimDeliveries({ input } = {}) {
  // TODO: Worker claim bằng FOR UPDATE SKIP LOCKED và lease có hạn.
  notImplemented('notifications.claimDeliveries');
}

// Ghi nhận gửi thành công hoặc lịch retry.
export async function recordDeliveryResult({ input } = {}) {
  // TODO: Worker lưu kết quả provider và lịch retry, không báo đã hiển thị giả.
  notImplemented('notifications.recordDeliveryResult');
}
