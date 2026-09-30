import { notImplemented } from '../../shared/errors/app-error.js';

// Flashcard và SRS: thẻ đến hạn, mức nhớ, lịch ôn, chống ghi trùng.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Lấy thẻ đến hạn theo ngôn ngữ hoặc khóa học.
export async function listDueCards({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('reviews.listDueCards');
}

// Lưu mức nhớ và cập nhật lịch SRS trong transaction.
export async function submitReview({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('reviews.submitReview');
}

// Lấy lịch và thống kê ôn tập của người dùng.
export async function getReviewSchedule({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('reviews.getReviewSchedule');
}

// Thêm thẻ từ một chủ đề, giữ nguyên lịch thẻ đã có.
export async function addCardsFromTopic({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('reviews.addCardsFromTopic');
}
