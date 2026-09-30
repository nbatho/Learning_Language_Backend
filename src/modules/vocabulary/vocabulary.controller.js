import * as service from './vocabulary.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function searchLexemes(req, res) {
  const result = await service.searchLexemes({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getLexeme(req, res) {
  const result = await service.getLexeme({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listTopics(req, res) {
  const result = await service.listTopics({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listTopicLexemes(req, res) {
  const result = await service.listTopicLexemes({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listLessonLexemes(req, res) {
  const result = await service.listLessonLexemes({ user: req.user, input: req.validated });
  return sendData(res, result);
}
