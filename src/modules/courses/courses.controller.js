import * as service from './courses.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listLanguages(req, res) {
  const result = await service.listLanguages({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listCourses(req, res) {
  const result = await service.listCourses({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getCourse(req, res) {
  const result = await service.getCourse({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listUnits(req, res) {
  const result = await service.listUnits({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function enrollCourse(req, res) {
  const result = await service.enrollCourse({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listEnrollments(req, res) {
  const result = await service.listEnrollments({ user: req.user, input: req.validated });
  return sendData(res, result);
}
