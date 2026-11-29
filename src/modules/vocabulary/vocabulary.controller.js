import { sendData } from '../../shared/http/respond.js';
import * as service from './vocabulary.service.js';

export async function scanImage(req, res) {
  res.set('Cache-Control', 'no-store');
  const result = await service.scanImage(req.validated.body, req.app.locals.scanOcrImage);
  return sendData(res, result);
}

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from vocabulary.contract.js (see src/routes/build-router.js).

// GET /api/v2/vocabulary/search — Tra từ
export async function searchLexemes(req, res) {
  const result = await service.searchLexemes({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/vocabulary/topics — Danh sách chủ đề
export async function listTopics(req, res) {
  const result = await service.listTopics({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/vocabulary/topics/:topicId/lexemes — Từ trong chủ đề
export async function listTopicLexemes(req, res) {
  const result = await service.listTopicLexemes({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/vocabulary/lessons/:lessonId/lexemes — Từ trong bài học
export async function listLessonLexemes(req, res) {
  const result = await service.listLessonLexemes({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/vocabulary/:lexemeId — Chi tiết từ
export async function getLexeme(req, res) {
  const result = await service.getLexeme({ user: req.user, input: req.validated });
  return sendData(res, result);
}
