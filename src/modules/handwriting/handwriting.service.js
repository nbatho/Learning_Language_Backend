import { notImplemented } from '../../shared/errors/app-error.js';

// Dự phòng: schema hiện chưa có bảng nét chữ hoặc lượt luyện handwriting.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê mẫu nét chữ Hán khi có nguồn học liệu.
export async function listStrokeGuides({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('handwriting.listStrokeGuides');
}

// Lấy hướng dẫn viết một chữ khi có nguồn học liệu.
export async function getStrokeGuide({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('handwriting.getStrokeGuide');
}

// Đánh giá nét viết sau khi có lưu trữ và bộ chấm thực.
export async function evaluateHandwriting({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('handwriting.evaluateHandwriting');
}
