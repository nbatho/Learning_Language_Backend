import { sendData } from '../../shared/http/respond.js';
import * as service from './assessments.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from assessments.contract.js (see src/routes/build-router.js).

// GET /api/v2/assessments/assignments/me — Bài kiểm tra được giao
export async function listAssignments(req, res) {
  const result = await service.listAssignments({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/assessments — Danh sách đề kiểm tra
export async function listAssessments(req, res) {
  const result = await service.listAssessments({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/assessments/attempts/:attemptId/content — Nội dung đề của lượt đang làm
export async function getAttemptContent(req, res) {
  const result = await service.getAttemptContent({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/assessments/:assessmentId — Chi tiết đề kiểm tra
export async function getAssessment(req, res) {
  const result = await service.getAssessment({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/assessments/assignments/:assignmentId/attempts — Bắt đầu bài kiểm tra
export async function startAttempt(req, res) {
  const result = await service.startAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// PUT /api/v2/assessments/attempts/:attemptId/responses/:itemId — Tự lưu đáp án
export async function saveResponse(req, res) {
  const result = await service.saveResponse({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/assessments/attempts/:attemptId/submit — Nộp bài kiểm tra
export async function submitAttempt(req, res) {
  const result = await service.submitAttempt({
    user: req.user,
    input: req.validated,
    aiClient: req.app.locals.assessmentAiClient,
    aiGradingEnabled: req.app.locals.assessmentAiGrading === 'auto',
  });
  return sendData(res, result);
}

// GET /api/v2/assessments/attempts/:attemptId/result — Kết quả bài kiểm tra
export async function getResult(req, res) {
  const result = await service.getResult({
    user: req.user,
    input: req.validated,
    aiClient: req.app.locals.assessmentAiClient,
    aiGradingEnabled: req.app.locals.assessmentAiGrading === 'auto',
  });
  return sendData(res, result);
}

// GET /api/v2/assessments/attempts/:attemptId/review — Đọc bài làm và bản ghi âm cho reviewer
export async function getReviewPackage(req, res) {
  const result = await service.getReviewPackage({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/assessments/attempts/:attemptId/reviewer — Phân công người chấm
export async function assignReviewer(req, res) {
  const result = await service.assignReviewer({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/assessments/attempts/:attemptId/rubric — Chấm rubric
export async function submitRubricScore(req, res) {
  const result = await service.submitRubricScore({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/assessments/attempts/:attemptId/review-requests — Yêu cầu xem lại điểm
export async function requestReview(req, res) {
  const result = await service.requestReview({ user: req.user, input: req.validated });
  return sendData(res, result);
}
