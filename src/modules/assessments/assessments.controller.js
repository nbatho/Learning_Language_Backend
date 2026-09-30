import * as service from './assessments.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listAssessments(req, res) {
  const result = await service.listAssessments({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getAssessment(req, res) {
  const result = await service.getAssessment({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function listAssignments(req, res) {
  const result = await service.listAssignments({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function startAttempt(req, res) {
  const result = await service.startAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function saveResponse(req, res) {
  const result = await service.saveResponse({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function submitAttempt(req, res) {
  const result = await service.submitAttempt({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getResult(req, res) {
  const result = await service.getResult({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function assignReviewer(req, res) {
  const result = await service.assignReviewer({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function submitRubricScore(req, res) {
  const result = await service.submitRubricScore({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function requestReview(req, res) {
  const result = await service.requestReview({ user: req.user, input: req.validated });
  return sendData(res, result);
}
