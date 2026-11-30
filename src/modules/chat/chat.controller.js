import { sendData } from '../../shared/http/respond.js';
import * as service from './chat.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, auth and validation come from chat.contract.js (see src/routes/build-router.js).

// GET /api/v2/chat/current — Phiên hội thoại hiện tại theo ngôn ngữ
export async function getCurrentSession(req, res) {
  const result = await service.getCurrentSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/chat/sessions — Danh sách phiên hội thoại
export async function listSessions(req, res) {
  const result = await service.listSessions({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/chat/sessions — Tạo phiên hội thoại mới
export async function createSession(req, res) {
  const result = await service.createSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/chat/sessions/:sessionId/messages — Lịch sử tin nhắn
export async function listMessages(req, res) {
  const result = await service.listMessages({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/chat/sessions/:sessionId/messages — Gửi tin nhắn và nhận phản hồi AI
export async function sendMessage(req, res) {
  const result = await service.sendMessage({
    user: req.user,
    input: req.validated,
    aiClient: req.app.locals.aiClient,
    dailyLimit: req.app.locals.chatDailyLimit,
  });
  return sendData(res, result);
}

// PATCH /api/v2/chat/sessions/:sessionId — Đổi tiêu đề hoặc lưu trữ phiên
export async function updateSession(req, res) {
  const result = await service.updateSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// DELETE /api/v2/chat/sessions/:sessionId — Xóa phiên hội thoại
export async function deleteSession(req, res) {
  const result = await service.deleteSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}
