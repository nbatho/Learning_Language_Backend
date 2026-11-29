import { sendData } from '../../shared/http/respond.js';
import * as service from './planner.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from planner.contract.js (see src/routes/build-router.js).

// GET /api/v2/planner/tasks — Lịch nhiệm vụ
export async function listTasks(req, res) {
  const result = await service.listTasks({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/planner/plans/:courseId — Kế hoạch học
export async function getPlan(req, res) {
  const result = await service.getPlan({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// PUT /api/v2/planner/plans/:courseId/goals — Lưu mục tiêu
export async function saveGoals(req, res) {
  const result = await service.saveGoals({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// PUT /api/v2/planner/plans/:courseId/availability — Cập nhật khung rảnh
export async function updateAvailability(req, res) {
  const result = await service.updateAvailability({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/planner/plans/:courseId/tasks/generate — Lập lịch nhiệm vụ
export async function generateTasks(req, res) {
  const result = await service.generateTasks({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function previewTasks(req, res) {
  return sendData(res, await service.previewTasks({ user: req.user, input: req.validated }));
}

// POST /api/v2/planner/tasks/:taskId/reschedule — Dời nhiệm vụ
export async function rescheduleTask(req, res) {
  const result = await service.rescheduleTask({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/planner/plans/:courseId/pause — Tạm dừng kế hoạch
export async function pausePlan(req, res) {
  const result = await service.pausePlan({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/planner/plans/:courseId/resume — Tiếp tục kế hoạch
export async function resumePlan(req, res) {
  const result = await service.resumePlan({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function cancelPlan(req, res) {
  return sendData(res, await service.cancelPlan({ user: req.user, input: req.validated }));
}

export async function completePlan(req, res) {
  return sendData(res, await service.completePlan({ user: req.user, input: req.validated }));
}

export async function deletePlan(req, res) {
  return sendData(res, await service.deletePlan({ user: req.user, input: req.validated }));
}

export async function skipTask(req, res) {
  return sendData(res, await service.skipTask({ user: req.user, input: req.validated }));
}

export async function cancelTask(req, res) {
  return sendData(res, await service.cancelTask({ user: req.user, input: req.validated }));
}
