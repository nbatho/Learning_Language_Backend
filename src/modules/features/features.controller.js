import * as service from './features.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function getAvailableFeatures(req, res) {
  const result = await service.getAvailableFeatures({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function updateLanguageFeatures(req, res) {
  const result = await service.updateLanguageFeatures({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function updateCourseFeatures(req, res) {
  const result = await service.updateCourseFeatures({ user: req.user, input: req.validated });
  return sendData(res, result);
}
