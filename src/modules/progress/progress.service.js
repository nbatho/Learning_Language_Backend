import { notImplemented } from '../../shared/errors/app-error.js';

// Tiến độ theo khóa, phiên học và thống kê tuần/tháng; tách loại kết quả.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('progress');
}
