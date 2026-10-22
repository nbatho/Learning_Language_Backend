import {
  array,
  bool,
  confirmation,
  dateTime,
  get,
  integer,
  nullable,
  number,
  object,
  optional,
  page,
  pageFields,
  post,
  put,
  receipt,
  ref,
  requestId,
  str,
  uuid,
} from '../../shared/contract.js';

const responseValue = { oneOf: [str(50000), array(str(100), 100)] };
const response = object({ itemId: uuid, value: responseValue });

export const schemas = {
  Assessment: object({
    id: uuid,
    courseId: uuid,
    title: str(200),
    type: str(40),
    durationMinutes: integer(1),
    sectionCount: integer(1),
    status: str(40),
  }),
  Assignment: object({
    id: uuid,
    assessmentId: uuid,
    opensAt: dateTime,
    dueAt: dateTime,
    status: str(40),
  }),
  AssessmentAttempt: object({
    id: uuid,
    assignmentId: uuid,
    status: str(40),
    expiresAt: dateTime,
    version: integer(),
    responses: optional(array(response)),
  }),
  AssessmentResult: object({
    attemptId: uuid,
    status: str(40),
    totalScore: nullable(number()),
    passed: nullable(bool),
    sections: array(object({ skill: str(40), score: nullable(number()) })),
  }),
};

export const routes = [
  get('/assignments/me', 'listAssignments', 'Bài kiểm tra được giao', {
    data: array(ref('Assignment')),
  }),
  get('/', 'listAssessments', 'Danh sách đề kiểm tra', {
    query: object({ courseId: uuid, ...pageFields }),
    data: page(ref('Assessment')),
  }),
  get('/:assessmentId', 'getAssessment', 'Chi tiết đề kiểm tra', {
    data: ref('Assessment'),
  }),
  post('/assignments/:assignmentId/attempts', 'startAttempt', 'Bắt đầu bài kiểm tra', {
    body: object({ clientRequestId: requestId }),
    data: ref('AssessmentAttempt'),
  }),
  put('/attempts/:attemptId/responses/:itemId', 'saveResponse', 'Tự lưu đáp án', {
    body: object({
      value: responseValue,
      expectedVersion: integer(),
      clientRequestId: requestId,
    }),
    data: object({
      attemptId: uuid,
      itemId: uuid,
      version: integer(),
      savedAt: dateTime,
    }),
  }),
  post('/attempts/:attemptId/submit', 'submitAttempt', 'Nộp bài kiểm tra', {
    body: object({ clientRequestId: requestId }),
    data: ref('AssessmentAttempt'),
  }),
  get('/attempts/:attemptId/result', 'getResult', 'Kết quả bài kiểm tra', {
    data: ref('AssessmentResult'),
  }),
  post('/attempts/:attemptId/reviewer', 'assignReviewer', 'Phân công người chấm', {
    roles: ['content_admin'],
    body: object({ reviewerId: uuid, sectionId: uuid }),
    data: confirmation,
  }),
  post('/attempts/:attemptId/rubric', 'submitRubricScore', 'Chấm rubric', {
    roles: ['reviewer'],
    body: object({
      sectionId: uuid,
      criteria: array(object({ criterionId: uuid, score: integer(0, 5) }), 4),
      expectedVersion: integer(),
      changeReason: optional(str(2000)),
    }),
    data: ref('AssessmentResult'),
  }),
  post('/attempts/:attemptId/review-requests', 'requestReview', 'Yêu cầu xem lại điểm', {
    body: object({ reason: str(2000) }),
    data: receipt,
  }),
];
