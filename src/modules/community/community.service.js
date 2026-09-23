import { notImplemented } from '../../shared/errors/app-error.js';

// Nhóm, thành viên, bài đăng, bình luận, báo cáo và nhật ký kiểm duyệt.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('community');
}
