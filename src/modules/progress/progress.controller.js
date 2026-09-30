import * as service from './progress.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function getCourseProgress(req, res) {
  const result = await service.getCourseProgress({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getLessonProgress(req, res) {
  const result = await service.getLessonProgress({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getWeeklyStats(req, res) {
  const result = await service.getWeeklyStats({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getMonthlyStats(req, res) {
  const result = await service.getMonthlyStats({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function startStudySession(req, res) {
  const result = await service.startStudySession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function heartbeatStudySession(req, res) {
  const result = await service.heartbeatStudySession({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function endStudySession(req, res) {
  const result = await service.endStudySession({ user: req.user, input: req.validated });
  return sendData(res, result);
}
