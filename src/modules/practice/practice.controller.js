import * as service from './practice.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listWritingPrompts(req, res) {
  const result = await service.listWritingPrompts({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listSpeakingPrompts(req, res) {
  const result = await service.listSpeakingPrompts({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function startPracticeSession(req, res) {
  const result = await service.startPracticeSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getPracticeSession(req, res) {
  const result = await service.getPracticeSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function abandonPracticeSession(req, res) {
  const result = await service.abandonPracticeSession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function recordSelfPractice(req, res) {
  const result = await service.recordSelfPractice({ user: req.user, input: req.validated });
  return sendData(res, result);
}
