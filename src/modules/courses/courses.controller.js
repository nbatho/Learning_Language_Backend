import { sendData } from '../../shared/http/respond.js';
import * as service from './courses.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from courses.contract.js (see src/routes/build-router.js).

// GET /api/v2/courses/languages — Danh sách ngôn ngữ
export async function listLanguages(req, res) {
  const result = await service.listLanguages({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/courses/me/enrollments — Khóa học đã ghi danh
export async function listEnrollments(req, res) {
  const result = await service.listEnrollments({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/courses — Danh sách khóa học
export async function listCourses(req, res) {
  const result = await service.listCourses({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/courses/:courseId — Chi tiết khóa học
export async function getCourse(req, res) {
  const result = await service.getCourse({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/courses/:courseId/units — Mô-đun trong khóa học
export async function listUnits(req, res) {
  const result = await service.listUnits({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/courses/:courseId/enrollments — Ghi danh khóa học
export async function enrollCourse(req, res) {
  const result = await service.enrollCourse({ user: req.user, input: req.validated });
  return sendData(res, result);
}
