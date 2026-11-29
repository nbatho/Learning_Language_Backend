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

export async function getFilterOptions(req, res) {
  return sendData(res, await service.getFilterOptions({ user: req.user, input: req.validated }));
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

// GET /api/v2/reviews/cards — Danh sách thẻ ôn
export async function listCards(req, res) {
  const result = await service.listCards({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// POST /api/v2/reviews/cards — Thêm một từ vào ôn tập
export async function addCard(req, res) {
  const result = await service.addCard({ user: req.user, input: req.validated });
  return sendData(res, result);
}

// DELETE /api/v2/reviews/cards/:cardId — Xóa thẻ ôn
export async function deleteCard(req, res) {
  const result = await service.deleteCard({ user: req.user, input: req.validated });
  return sendData(res, result);
}
