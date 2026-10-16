import { sendData } from '../../shared/http/respond.js';
import * as service from './progress.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from progress.contract.js (see src/routes/build-router.js).

// GET /api/v2/progress/courses/:courseId — Tiến độ khóa học
export async function getCourseProgress(req, res) {
  const result = await service.getCourseProgress({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/progress/lessons/:lessonId — Tiến độ bài học
export async function getLessonProgress(req, res) {
  const result = await service.getLessonProgress({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/progress/stats/weekly — Thống kê tuần
export async function getWeeklyStats(req, res) {
  const result = await service.getWeeklyStats({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/progress/stats/monthly — Thống kê tháng
export async function getMonthlyStats(req, res) {
  const result = await service.getMonthlyStats({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/progress/study-sessions — Bắt đầu phiên học
export async function startStudySession(req, res) {
  const result = await service.startStudySession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/progress/study-sessions/:sessionId/heartbeat — Gửi heartbeat phiên học
export async function heartbeatStudySession(req, res) {
  const result = await service.heartbeatStudySession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/progress/study-sessions/:sessionId/end — Kết thúc phiên học
export async function endStudySession(req, res) {
  const result = await service.endStudySession({ user: req.user, input: req.validated });
  return sendData(res, result);
}
