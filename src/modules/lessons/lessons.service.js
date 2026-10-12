import { notImplemented } from '../../shared/errors/app-error.js';

// Nội dung bài học, học liệu nghe/đọc, điều kiện mở bài và revision.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê bài học theo khóa hoặc mô-đun.
export async function listLessons({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('lessons.listLessons');
}

// Lấy nội dung bài đã phát hành, lọc đáp án và transcript cần ẩn.
export async function getLesson({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('lessons.getLesson');
}

// Lấy tiến độ bài của người dùng.
// Cùng dữ liệu với GET /progress/lessons/:lessonId.
export async function getLessonProgress({ user, input } = {}) {
  const progress = await import('../progress/progress.service.js');
  return progress.getLessonProgress({ user, input });
}

// Kiểm tra ghi danh, tiên quyết và feature trước khi học.
export async function checkLessonAccess({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('lessons.checkLessonAccess');
}

// Phát hành revision sau khi kiểm tra học liệu và quyền biên tập.
export async function publishLesson({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('lessons.publishLesson');
}
