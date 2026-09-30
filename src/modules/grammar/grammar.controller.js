import * as service from './grammar.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listGrammarPoints(req, res) {
  const result = await service.listGrammarPoints({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getGrammarPoint(req, res) {
  const result = await service.getGrammarPoint({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listGrammarExercises(req, res) {
  const result = await service.listGrammarExercises({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listIncorrectGrammarExercises(req, res) {
  const result = await service.listIncorrectGrammarExercises({ user: req.user, input: req.validated });
  return sendData(res, result);
}
