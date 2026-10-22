import { sendData } from '../../shared/http/respond.js';
import * as service from './reviews.service.js';

// HTTP layer: read the validated request, call the service, send the response.
// Route, roles and validation come from reviews.contract.js (see src/routes/build-router.js).

// GET /api/v2/reviews/due — Thẻ đến hạn
export async function listDueCards(req, res) {
  const result = await service.listDueCards({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// GET /api/v2/reviews/schedule — Lịch ôn tập
export async function getReviewSchedule(req, res) {
  const result = await service.getReviewSchedule({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/reviews — Gửi kết quả ôn thẻ
export async function submitReview(req, res) {
  const result = await service.submitReview({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/reviews/topics/:topicId/cards — Thêm thẻ từ chủ đề
export async function addCardsFromTopic(req, res) {
  const result = await service.addCardsFromTopic({ user: req.user, input: req.validated });
  return sendData(res, result);
}
