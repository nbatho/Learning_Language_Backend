import { sendData } from '../../shared/http/respond.js';
import * as service from './pronunciation.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from pronunciation.contract.js (see src/routes/build-router.js).

// GET /api/v2/pronunciation/tasks — Câu luyện phát âm
export async function listTasks(req, res) {
  const result = await service.listTasks({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/pronunciation/tasks/:taskId — Chi tiết câu phát âm
export async function getTask(req, res) {
  const result = await service.getTask({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/pronunciation/media — Xin upload audio phát âm
export async function createMedia(req, res) {
  const result = await service.createMedia({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/pronunciation/media/:mediaId/complete — Xác nhận đã upload audio
export async function completeMedia(req, res) {
  const result = await service.completeMedia({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/pronunciation/attempts — Lịch sử phát âm
export async function listAttempts(req, res) {
  const result = await service.listAttempts({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/pronunciation/attempts — Tạo lượt phát âm
export async function createAttempt(req, res) {
  const result = await service.createAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/pronunciation/attempts/:attemptId — Trạng thái lượt phát âm
export async function getAttempt(req, res) {
  const result = await service.getAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}
