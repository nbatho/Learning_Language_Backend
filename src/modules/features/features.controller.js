import { sendData } from '../../shared/http/respond.js';
import * as service from './features.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from features.contract.js (see src/routes/build-router.js).

// GET /api/v2/features/courses/:courseId — Chức năng khả dụng của khóa
export async function getAvailableFeatures(req, res) {
  const result = await service.getAvailableFeatures({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// PATCH /api/v2/features/languages/:languageCode — Cập nhật chức năng của ngôn ngữ
export async function updateLanguageFeatures(req, res) {
  const result = await service.updateLanguageFeatures({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// PATCH /api/v2/features/courses/:courseId — Cập nhật chức năng của khóa
export async function updateCourseFeatures(req, res) {
  const result = await service.updateCourseFeatures({ user: req.user, input: req.validated });
  return sendData(res, result);
}
