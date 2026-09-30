import * as service from './reviews.service.js';
import { sendData } from '../../shared/http/respond.js';

// TODO: Đăng ký route và schema validation cho từng hàm trước khi mở API.
export async function listDueCards(req, res) {
  const result = await service.listDueCards({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function submitReview(req, res) {
  const result = await service.submitReview({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function getReviewSchedule(req, res) {
  const result = await service.getReviewSchedule({ user: req.user, input: req.validated });
  return sendData(res, result);
}

export async function addCardsFromTopic(req, res) {
  const result = await service.addCardsFromTopic({ user: req.user, input: req.validated });
  return sendData(res, result);
}
