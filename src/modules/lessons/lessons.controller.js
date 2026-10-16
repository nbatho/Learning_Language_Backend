import { sendData } from '../../shared/http/respond.js';
import * as service from './lessons.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from lessons.contract.js (see src/routes/build-router.js).

// GET /api/v2/lessons — Danh sách bài học
export async function listLessons(req, res) {
  const result = await service.listLessons({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/lessons/:lessonId — Nội dung bài học
export async function getLesson(req, res) {
  const result = await service.getLesson({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/lessons/:lessonId/progress — Tiến độ bài học
export async function getLessonProgress(req, res) {
  const result = await service.getLessonProgress({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/lessons/:lessonId/publish — Phát hành bài học
export async function publishLesson(req, res) {
  const result = await service.publishLesson({ user: req.user, input: req.validated });
  return sendData(res, result);
}
