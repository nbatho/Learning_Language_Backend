import { notImplemented } from '../../shared/errors/app-error.js';

// Nhóm, thành viên, bài đăng, bình luận, báo cáo và nhật ký kiểm duyệt.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê nhóm đang hoạt động khi feature được bật.
export async function listGroups({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('community.listGroups');
}

// Tham gia nhóm theo quyền và trạng thái.
export async function joinGroup({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('community.joinGroup');
}

// Rời nhóm và cập nhật membership.
export async function leaveGroup({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('community.leaveGroup');
}

// Liệt kê bài đăng theo nhóm và quyền truy cập.
export async function listPosts({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('community.listPosts');
}

// Đăng bài sau khi kiểm tra thành viên và nội dung.
export async function createPost({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('community.createPost');
}

// Bình luận trong nhóm theo quyền thành viên.
export async function addComment({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('community.addComment');
}

// Báo cáo bài viết hoặc bình luận.
export async function reportContent({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('community.reportContent');
}

// Xử lý báo cáo và ghi audit với quyền kiểm duyệt.
export async function moderateReport({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('community.moderateReport');
}
