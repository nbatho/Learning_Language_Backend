import { notImplemented } from '../../shared/errors/app-error.js';

// Câu mẫu, audio đã xác nhận, tác vụ đánh giá phát âm, trạng thái, phản hồi và lịch sử.
// Liệt kê câu mẫu và audio đã xác nhận.
export async function listTasks({ user, input } = {}) {
  notImplemented('pronunciation.listTasks');
}

// Lấy chi tiết tác vụ phát âm.
export async function getTask({ user, input } = {}) {
  notImplemented('pronunciation.getTask');
}

// Xin upload audio: tạo media 'pending' (expires_at ≤ 24h, consented_at = now()) và trả URL upload có hạn.
export async function createMedia({ user, input } = {}) {
  // TODO: Cần adapter Storage; createAttempt xác minh object (HEAD, size, type) rồi chuyển media sang 'ready'.
  notImplemented('pronunciation.createMedia');
}

// Tạo lượt phát âm gắn media đã sẵn sàng.
export async function createAttempt({ user, input } = {}) {
  notImplemented('pronunciation.createAttempt');
}

// Lấy trạng thái và phản hồi của lượt phát âm.
export async function getAttempt({ user, input } = {}) {
  notImplemented('pronunciation.getAttempt');
}

// Liệt kê lịch sử lượt phát âm của người dùng.
export async function listAttempts({ user, input } = {}) {
  notImplemented('pronunciation.listAttempts');
}

// Lưu kết quả từ bộ chấm thật và cập nhật trạng thái.
export async function saveEvaluation({ input } = {}) {
  // TODO: Chỉ adapter/worker được gọi; xác minh phản hồi bộ chấm trước khi lưu.
  notImplemented('pronunciation.saveEvaluation');
}
