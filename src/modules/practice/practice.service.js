import { notImplemented } from '../../shared/errors/app-error.js';

// Đề và hướng dẫn tự luyện Writing/Speaking; ghi nhận đã luyện, không tự tạo điểm.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê đề tự luyện Writing đã phát hành.
export async function listWritingPrompts({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('practice.listWritingPrompts');
}

// Liệt kê đề tự luyện Speaking đã phát hành.
export async function listSpeakingPrompts({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('practice.listSpeakingPrompts');
}

// Tạo hoặc khôi phục phiên luyện bài học trên mobile.
export async function startPracticeSession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('practice.startPracticeSession');
}

// Lấy phiên và đáp án đã nộp của người dùng.
export async function getPracticeSession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('practice.getPracticeSession');
}

// Hủy phiên đang luyện theo quyền sở hữu.
export async function abandonPracticeSession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('practice.abandonPracticeSession');
}

// Ghi nhận đã tự luyện, không tạo điểm chấm giả.
export async function recordSelfPractice({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('practice.recordSelfPractice');
}
