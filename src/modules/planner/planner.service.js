import { notImplemented } from '../../shared/errors/app-error.js';

// Mục tiêu, múi giờ, khung rảnh, lập lịch nhiệm vụ, dời buổi và tạm dừng.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Lấy kế hoạch học của người dùng theo khóa.
export async function getPlan({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('planner.getPlan');
}

// Tạo hoặc cập nhật mục tiêu học.
export async function saveGoals({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('planner.saveGoals');
}

// Lưu múi giờ và khung rảnh đã kiểm tra.
export async function updateAvailability({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('planner.updateAvailability');
}

// Lập lịch nhiệm vụ, kiểm tra xung đột và version.
export async function generateTasks({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('planner.generateTasks');
}

// Liệt kê nhiệm vụ theo khoảng ngày.
export async function listTasks({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('planner.listTasks');
}

// Dời nhiệm vụ và cập nhật schedule version.
export async function rescheduleTask({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('planner.rescheduleTask');
}

// Tạm dừng kế hoạch và hủy nhắc liên quan.
export async function pausePlan({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('planner.pausePlan');
}

// Tiếp tục kế hoạch và lập lại lịch phù hợp.
export async function resumePlan({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('planner.resumePlan');
}
