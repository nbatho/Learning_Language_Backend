import * as service from './handwriting.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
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
