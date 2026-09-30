import { notImplemented } from '../../shared/errors/app-error.js';

// Câu mẫu, audio đã xác nhận, tác vụ đánh giá phát âm, trạng thái, phản hồi và lịch sử.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê câu mẫu và audio đã xác nhận.
export async function listTasks({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('pronunciation.listTasks');
}

// Lấy chi tiết tác vụ phát âm.
export async function getTask({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('pronunciation.getTask');
}

// Tạo lượt phát âm gắn media đã sẵn sàng.
export async function createAttempt({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('pronunciation.createAttempt');
}

// Lấy trạng thái và phản hồi của lượt phát âm.
export async function getAttempt({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('pronunciation.getAttempt');
}

// Liệt kê lịch sử lượt phát âm của người dùng.
export async function listAttempts({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('pronunciation.listAttempts');
}

// Lưu kết quả từ bộ chấm thật và cập nhật trạng thái.
export async function saveEvaluation({ input } = {}) {
  // TODO: Chỉ adapter/worker được gọi; xác minh phản hồi bộ chấm trước khi lưu.
  notImplemented('pronunciation.saveEvaluation');
}
