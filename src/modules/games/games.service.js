import { notImplemented } from '../../shared/errors/app-error.js';

// Phiên ghép từ/trắc nghiệm nhanh; server kiểm soát thời gian, đáp án và điểm.
// Tạo phiên trò chơi với câu hỏi và hạn giờ server.
export async function startSession({ user, input } = {}) {
  notImplemented('games.startSession');
}

// Lấy phiên, không lộ key hoặc snapshot nội bộ.
export async function getSession({ user, input } = {}) {
  notImplemented('games.getSession');
}

// Nhận đáp án đầu tiên trong hạn và tính điểm server.
export async function submitAnswer({ user, input } = {}) {
  notImplemented('games.submitAnswer');
}

// Chốt phiên và trả kết quả được phép hiển thị.
export async function finishSession({ user, input } = {}) {
  notImplemented('games.finishSession');
}
