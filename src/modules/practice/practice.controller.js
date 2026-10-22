import { sendData } from '../../shared/http/respond.js';
import * as service from './practice.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from practice.contract.js (see src/routes/build-router.js).

// GET /api/v2/practice/writing-prompts — Đề tự luyện Writing
export async function listWritingPrompts(req, res) {
  const result = await service.listWritingPrompts({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/practice/speaking-prompts — Đề tự luyện Speaking
export async function listSpeakingPrompts(req, res) {
  const result = await service.listSpeakingPrompts({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/practice/sessions — Mở hoặc khôi phục phiên luyện
export async function startPracticeSession(req, res) {
  const result = await service.startPracticeSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/practice/sessions/:sessionId — Chi tiết phiên luyện
export async function getPracticeSession(req, res) {
  const result = await service.getPracticeSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/practice/sessions/:sessionId/abandon — Hủy phiên luyện
export async function abandonPracticeSession(req, res) {
  const result = await service.abandonPracticeSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/practice/self-practice — Ghi nhận tự luyện
export async function recordSelfPractice(req, res) {
  const result = await service.recordSelfPractice({ user: req.user, input: req.validated });
  return sendData(res, result);
}
