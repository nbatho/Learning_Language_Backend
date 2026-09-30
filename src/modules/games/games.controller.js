import * as service from './games.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function startSession(req, res) {
  const result = await service.startSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getSession(req, res) {
  const result = await service.getSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function submitAnswer(req, res) {
  const result = await service.submitAnswer({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function finishSession(req, res) {
  const result = await service.finishSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}
