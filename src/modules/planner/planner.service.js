import { notImplemented } from '../../shared/errors/app-error.js';

// Mục tiêu, múi giờ, khung rảnh, lập lịch nhiệm vụ, dời buổi và tạm dừng.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('planner');
}
