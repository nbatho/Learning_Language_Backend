import { notImplemented } from '../../shared/errors/app-error.js';

// Nhận đáp án, chấm khách quan, lời giải; lưu attempt và tiến độ trong cùng transaction.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê bài tập của bài học, không trả khóa đáp án.
export async function listLessonExercises({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('exercises.listLessonExercises');
}

// Lấy một bài tập được phép làm.
export async function getExercise({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('exercises.getExercise');
}

// Chấm đáp án từng câu, lưu phiên và chống request trùng.
export async function submitAnswer({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('exercises.submitAnswer');
}

// Chấm lượt nộp toàn bài và cập nhật activity trong transaction.
export async function submitLessonAttempt({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('exercises.submitLessonAttempt');
}

// Lấy kết quả lượt làm bài thuộc người dùng.
export async function getAttempt({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('exercises.getAttempt');
}
