import {
  array,
  bool,
  confirmation,
  date,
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
  str,
  uuid,
  values,
} from '../../shared/contract.js';

const reviewFilter = {
  languageCode: language,
  courseId: optional(uuid),
  topicId: optional(uuid),
  state: optional(values('due', 'new', 'all')),
};
const filterOption = object({ id: uuid, title: str() });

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
    query: object({ ...reviewFilter, limit: optional(integer(1, 100)) }),
    data: array(ref('ReviewCard')),
  }),
  get('/schedule', 'getReviewSchedule', 'Lịch ôn tập', {
    query: object({ ...reviewFilter, summaryOnly: optional(values('true')) }),
    data: object({
      dueCount: integer(),
      matchingCount: integer(),
      savedCount: integer(),
      nextDueAt: nullable(dateTime),
      dailyCounts: { ...array(object({ date, count: integer() }), 7), minItems: 7 },
      cards: array(ref('ReviewCard')),
    }),
  }),
  get('/filters', 'getFilterOptions', 'Tùy chọn lọc thẻ ôn', {
    query: object({ languageCode: language }),
    data: object({ courses: array(filterOption), topics: array(filterOption) }),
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
