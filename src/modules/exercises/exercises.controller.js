import * as service from './exercises.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listLessonExercises(req, res) {
  const result = await service.listLessonExercises({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getExercise(req, res) {
  const result = await service.getExercise({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function submitAnswer(req, res) {
  const result = await service.submitAnswer({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function submitLessonAttempt(req, res) {
  const result = await service.submitLessonAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getAttempt(req, res) {
  const result = await service.getAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}
