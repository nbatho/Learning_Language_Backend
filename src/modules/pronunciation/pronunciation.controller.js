import * as service from './pronunciation.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listTasks(req, res) {
  const result = await service.listTasks({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getTask(req, res) {
  const result = await service.getTask({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function createAttempt(req, res) {
  const result = await service.createAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getAttempt(req, res) {
  const result = await service.getAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listAttempts(req, res) {
  const result = await service.listAttempts({ user: req.user, input: req.validated });
  return sendData(res, result);
}
