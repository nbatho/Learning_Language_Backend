import * as service from './handwriting.service.js';
import { sendData } from '../../shared/http/respond.js';

// Hai route hướng dẫn và validation được đăng ký qua contracts.handwriting.
// evaluateHandwriting được giữ trong cấu trúc module nhưng không mở thành API.
export async function listStrokeGuides(req, res) {
  const result = await service.listStrokeGuides({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getStrokeGuide(req, res) {
  const result = await service.getStrokeGuide({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function evaluateHandwriting(req, res) {
  const result = await service.evaluateHandwriting({ user: req.user, input: req.validated });
  return sendData(res, result);
}
