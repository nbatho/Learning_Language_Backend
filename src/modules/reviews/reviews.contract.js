import {
  array,
  bool,
  confirmation,
  dateTime,
  del,
  get,
  integer,
  language,
  nullable,
  number,
  object,
  optional,
  page,
  pageFields,
  post,
  ref,
  requestId,
  uuid,
  values,
} from '../../shared/contract.js';

export const schemas = {
  // intervalDays and lexeme are optional only because results stored before they existed are replayed as they were.
  // Every card read from the server carries both; lexeme is the word in the learner's explanation locale.
  ReviewCard: object({
    id: uuid,
    lexemeId: uuid,
    dueAt: dateTime,
    version: integer(),
    ease: number(1, 5),
    intervalDays: optional(integer(0, 365)),
    lexeme: optional(nullable(ref('Lexeme'))),
  }),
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
  // state: due = due now; learning = interval under MASTERED_DAYS; mastered = interval of MASTERED_DAYS or more.
  get('/cards', 'listCards', 'Danh sách thẻ ôn', {
    query: object({
      languageCode: language,
      courseId: optional(uuid),
      state: optional(values('due', 'learning', 'mastered')),
      ...pageFields,
    }),
    data: page(ref('ReviewCard')),
  }),
  post('/cards', 'addCard', 'Thêm một từ vào ôn tập', {
    body: object({ lexemeId: uuid, courseId: optional(uuid) }),
    data: object({ card: ref('ReviewCard'), created: bool }),
  }),
  del('/cards/:cardId', 'deleteCard', 'Xóa thẻ ôn', { data: confirmation }),
];
