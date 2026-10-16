import {
  array,
  dateTime,
  get,
  integer,
  language,
  nullable,
  number,
  object,
  optional,
  post,
  ref,
  requestId,
  uuid,
} from '../../shared/contract.js';

export const schemas = {
  ReviewCard: object({ id: uuid, lexemeId: uuid, dueAt: dateTime, version: integer(), ease: number(1, 5) }),
};

export const routes = [
  get('/due', 'listDueCards', 'Thẻ đến hạn', {
    query: object({ languageCode: language, courseId: optional(uuid), limit: optional(integer(1, 100)) }),
    data: array(ref('ReviewCard')),
  }),
  get('/schedule', 'getReviewSchedule', 'Lịch ôn tập', {
    query: object({ languageCode: language, courseId: optional(uuid) }),
    data: object({ dueCount: integer(), nextDueAt: nullable(dateTime), cards: array(ref('ReviewCard')) }),
  }),
  post('/', 'submitReview', 'Gửi kết quả ôn thẻ', {
    body: object({
      cardId: uuid,
      rating: integer(0, 5),
      expectedVersion: integer(),
      clientRequestId: requestId,
      courseId: optional(uuid),
    }),
    data: ref('ReviewCard'),
  }),
  post('/topics/:topicId/cards', 'addCardsFromTopic', 'Thêm thẻ từ chủ đề', {
    body: object({ courseId: optional(uuid) }),
    data: object({ addedCount: integer(), existingCount: integer() }),
  }),
];
