import * as service from './lessons.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listLessons(req, res) {
  const result = await service.listLessons({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getLesson(req, res) {
  const result = await service.getLesson({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getLessonProgress(req, res) {
  const result = await service.getLessonProgress({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function publishLesson(req, res) {
  const result = await service.publishLesson({ user: req.user, input: req.validated });
  return sendData(res, result);
}
