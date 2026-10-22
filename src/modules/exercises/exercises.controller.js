import { sendData } from '../../shared/http/respond.js';
import * as service from './exercises.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from exercises.contract.js (see src/routes/build-router.js).

// GET /api/v2/exercises/lessons/:lessonId — Bài tập trong bài học
export async function listLessonExercises(req, res) {
  const result = await service.listLessonExercises({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/exercises/attempts/:attemptId — Kết quả lượt làm bài
export async function getAttempt(req, res) {
  const result = await service.getAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/exercises/:exerciseId — Chi tiết bài tập
export async function getExercise(req, res) {
  const result = await service.getExercise({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/exercises/:exerciseId/attempts — Nộp đáp án từng câu
export async function submitAnswer(req, res) {
  const result = await service.submitAnswer({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/exercises/lessons/:lessonId/attempts — Nộp toàn bài
export async function submitLessonAttempt(req, res) {
  const result = await service.submitLessonAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}
