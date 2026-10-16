import { sendData } from '../../shared/http/respond.js';
import * as service from './games.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from games.contract.js (see src/routes/build-router.js).

// POST /api/v2/games/sessions — Bắt đầu trò chơi
export async function startSession(req, res) {
  const result = await service.startSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/games/sessions/:sessionId — Trạng thái trò chơi
export async function getSession(req, res) {
  const result = await service.getSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/games/sessions/:sessionId/answers — Trả lời câu trò chơi
export async function submitAnswer(req, res) {
  const result = await service.submitAnswer({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/games/sessions/:sessionId/finish — Kết thúc trò chơi
export async function finishSession(req, res) {
  const result = await service.finishSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}
