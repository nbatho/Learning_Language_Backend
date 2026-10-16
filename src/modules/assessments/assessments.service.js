import { notImplemented } from '../../shared/errors/app-error.js';

// Đề, phân công, phiên thi, hạn giờ, tự lưu/nộp bài, rubric, người chấm và yêu cầu xem lại.
// Liệt kê đề được phép xem.
export async function listAssessments({ user, input } = {}) {
  notImplemented('assessments.listAssessments');
}

// Lấy cấu trúc đề theo quyền và trạng thái.
export async function getAssessment({ user, input } = {}) {
  notImplemented('assessments.getAssessment');
}

// Liệt kê bài kiểm tra được giao.
export async function listAssignments({ user, input } = {}) {
  notImplemented('assessments.listAssignments');
}

// Mở phiên thi với hạn giờ do server tính.
export async function startAttempt({ user, input } = {}) {
  notImplemented('assessments.startAttempt');
}

// Tự lưu câu trả lời theo version và quyền sở hữu.
export async function saveResponse({ user, input } = {}) {
  notImplemented('assessments.saveResponse');
}

// Nộp bài, chấm phần khách quan và giao phần tự luận.
export async function submitAttempt({ user, input } = {}) {
  notImplemented('assessments.submitAttempt');
}

// Lấy kết quả chỉ khi đủ điều kiện công bố.
export async function getResult({ user, input } = {}) {
  notImplemented('assessments.getResult');
}

// Phân công người chấm theo phạm vi và quyền.
export async function assignReviewer({ user, input } = {}) {
  notImplemented('assessments.assignReviewer');
}

// Lưu điểm rubric, section result và audit trong transaction.
export async function submitRubricScore({ user, input } = {}) {
  notImplemented('assessments.submitRubricScore');
}

// Yêu cầu xem lại kết quả còn trong hạn.
export async function requestReview({ user, input } = {}) {
  notImplemented('assessments.requestReview');
}
