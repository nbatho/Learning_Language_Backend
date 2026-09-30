import * as service from './planner.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function getPlan(req, res) {
  const result = await service.getPlan({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function saveGoals(req, res) {
  const result = await service.saveGoals({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function updateAvailability(req, res) {
  const result = await service.updateAvailability({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function generateTasks(req, res) {
  const result = await service.generateTasks({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listTasks(req, res) {
  const result = await service.listTasks({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function rescheduleTask(req, res) {
  const result = await service.rescheduleTask({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function pausePlan(req, res) {
  const result = await service.pausePlan({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function resumePlan(req, res) {
  const result = await service.resumePlan({ user: req.user, input: req.validated });
  return sendData(res, result);
}
