import { sendData } from '../../shared/http/respond.js';
import * as service from './grammar.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from grammar.contract.js (see src/routes/build-router.js).

// GET /api/v2/grammar/incorrect-exercises — Câu ngữ pháp cần luyện lại
export async function listIncorrectGrammarExercises(req, res) {
  const result = await service.listIncorrectGrammarExercises({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/grammar — Danh sách điểm ngữ pháp
export async function listGrammarPoints(req, res) {
  const result = await service.listGrammarPoints({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/grammar/:grammarPointId/exercises — Bài tập theo điểm ngữ pháp
export async function listGrammarExercises(req, res) {
  const result = await service.listGrammarExercises({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/grammar/:grammarPointId — Chi tiết điểm ngữ pháp
export async function getGrammarPoint(req, res) {
  const result = await service.getGrammarPoint({ user: req.user, input: req.validated });
  return sendData(res, result);
}
