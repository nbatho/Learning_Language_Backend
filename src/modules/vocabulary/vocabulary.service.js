import { notImplemented } from '../../shared/errors/app-error.js';

// Tra từ Trung/Anh/nghĩa Việt, phiên âm, ví dụ, audio, chủ đề và từ theo chủ đề.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Tra từ theo ngôn ngữ, chữ, phiên âm hoặc nghĩa.
export async function searchLexemes({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('vocabulary.searchLexemes');
}

// Lấy từ, nghĩa, ví dụ và media đã duyệt.
export async function getLexeme({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('vocabulary.getLexeme');
}

// Liệt kê chủ đề từ vựng.
export async function listTopics({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('vocabulary.listTopics');
}

// Liệt kê từ theo chủ đề và ngôn ngữ.
export async function listTopicLexemes({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('vocabulary.listTopicLexemes');
}

// Liệt kê từ vựng liên kết với bài học.
export async function listLessonLexemes({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('vocabulary.listLessonLexemes');
}
