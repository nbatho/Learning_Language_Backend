import { notImplemented } from '../../shared/errors/app-error.js';

// Mục tiêu, múi giờ, khung rảnh, lập lịch nhiệm vụ, dời buổi và tạm dừng.
// Lấy kế hoạch học của người dùng theo khóa.
export async function getPlan({ user, input } = {}) {
  notImplemented('planner.getPlan');
}

// Tạo hoặc cập nhật mục tiêu học.
export async function saveGoals({ user, input } = {}) {
  notImplemented('planner.saveGoals');
}

// Lưu múi giờ và khung rảnh đã kiểm tra.
export async function updateAvailability({ user, input } = {}) {
  notImplemented('planner.updateAvailability');
}

// Lập lịch nhiệm vụ, kiểm tra xung đột và version.
export async function generateTasks({ user, input } = {}) {
  notImplemented('planner.generateTasks');
}

// Liệt kê nhiệm vụ theo khoảng ngày.
export async function listTasks({ user, input } = {}) {
  notImplemented('planner.listTasks');
}

// Dời nhiệm vụ và cập nhật schedule version.
export async function rescheduleTask({ user, input } = {}) {
  notImplemented('planner.rescheduleTask');
}

// Tạm dừng kế hoạch và hủy nhắc liên quan.
export async function pausePlan({ user, input } = {}) {
  notImplemented('planner.pausePlan');
}

// Tiếp tục kế hoạch và lập lại lịch phù hợp.
export async function resumePlan({ user, input } = {}) {
  notImplemented('planner.resumePlan');
}
