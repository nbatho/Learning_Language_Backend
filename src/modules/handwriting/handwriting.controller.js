import { sendData } from '../../shared/http/respond.js';
import * as service from './handwriting.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from handwriting.contract.js (see src/routes/build-router.js).

// GET /api/v2/handwriting/guides — Danh sách 214 bộ thủ tiếng Trung
export async function listStrokeGuides(req, res) {
  const result = await service.listStrokeGuides({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/handwriting/guides/:character — Hướng dẫn bộ thủ và chữ liên quan
export async function getStrokeGuide(req, res) {
  const result = await service.getStrokeGuide({ user: req.user, input: req.validated });
  return sendData(res, result);
}
