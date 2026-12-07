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
  values,
} from '../../shared/contract.js';

// Text (option ID, short or written answer), option IDs in order (ordering) or { promptId: optionId } (matching).
const matchingValue = { type: 'object', additionalProperties: str(100), maxProperties: 100 };
const responseValue = { oneOf: [str(50000), array(str(100), 100), matchingValue] };
const option = object({ id: str(100), text: str(1000), pinyin: optional(str(200)) });
// A saved answer: value for text/option answers, mediaId of the recording for speaking items.
const response = object({ itemId: uuid, value: optional(responseValue), mediaId: optional(uuid) });
const contentItem = object({
  id: uuid,
  type: str(40),
  skill: str(40),
  points: number(0, 1000000),
  answerable: bool,
  prompt: str(5000),
  options: array(option),
  // matching only: the left column; each prompt is matched to one option.
  prompts: optional(array(option)),
  stimulus: optional(object({ type: str(40), text: optional(str(50000)), mediaUrl: optional(str(2048)) })),
  response: nullable(object({ value: optional(responseValue), mediaId: optional(uuid), version: integer() })),
});
const rubricList = array(
  object({
    skill: values('writing', 'speaking'),
    criteria: array(
      object({
        title: str(255),
        description: optional(str(2000)),
        levels: optional(array(str(2000), 6)),
      }),
      4,
    ),
  }),
  10,
);

const sectionRubricCriterion = object({
  title: str(255),
  score: integer(0, 5),
  maxScore: integer(1, 5),
});
const resultSection = object({
  skill: str(40),
  score: nullable(number()),
  criteriaScores: optional(array(sectionRubricCriterion, 4)),
  feedback: optional(str(2000)),
  gradedBy: optional(values('ai', 'reviewer')),
});
const reviewRubricCriterion = object({
  id: optional(uuid),
  title: str(255),
  description: optional(str(2000)),
  levels: optional(array(str(2000), 6)),
});
const reviewItem = object({
  itemId: uuid,
  prompt: str(5000),
  stimulusText: optional(str(50000)),
  responseId: nullable(uuid),
  answerText: nullable(str(50000)),
  mediaId: nullable(uuid),
  audioUrl: nullable(str(4096)),
  purged: bool,
});
const reviewSection = object({
  sectionId: uuid,
  skill: values('writing', 'speaking'),
  reviewAssignmentId: uuid,
  reviewStatus: str(40),
  currentVersion: integer(),
  currentScore: nullable(number()),
  currentFeedback: nullable(str(2000)),
  rubric: array(reviewRubricCriterion, 4),
  items: array(reviewItem, 20),
});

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
  // attemptCount excludes cancelled attempts; canRetake: the latest attempt failed, attempts are left and the
  // assignment is still open (docs/decisions-pending.md §3, §4).
  Assignment: object({
    id: uuid,
    assessmentId: uuid,
    opensAt: dateTime,
    dueAt: dateTime,
    status: str(40),
    kind: values('periodic', 'module_final'),
    attemptCount: integer(),
    maxAttempts: integer(1),
    latestAttemptId: nullable(uuid),
    latestAttemptStatus: nullable(str(40)),
    latestAttemptExpiresAt: nullable(dateTime),
    latestAttemptTimedOut: bool,
    canRetake: bool,
    latestScore: optional(number(0, 100)),
    comparisonKey: optional(str(32)),
  }),
  AssessmentAttempt: object({
    id: uuid,
    assignmentId: uuid,
    status: str(40),
    expiresAt: dateTime,
    version: integer(),
    responses: optional(array(response)),
  }),
  AssessmentContent: object({
    attemptId: uuid,
    assessmentId: uuid,
    expiresAt: dateTime,
    listeningMaxPlays: nullable(integer(0, 100)),
    rubrics: optional(rubricList),
    sections: array(
      object({ id: uuid, skill: str(40), durationMinutes: integer(1), items: array(contentItem, 500) }),
      10,
    ),
  }),
  // scoresHidden: a module final shows no score to the learner until its final result (§6).
  AssessmentResult: object({
    attemptId: uuid,
    assignmentId: uuid,
    status: str(40),
    scoresHidden: bool,
    canRetake: bool,
    totalScore: nullable(number()),
    passed: nullable(bool),
    rubrics: optional(rubricList),
    sections: array(resultSection),
  }),
  AssessmentReview: object({
    attemptId: uuid,
    assessmentId: uuid,
    status: str(40),
    submittedAt: nullable(dateTime),
    sections: array(reviewSection, 4),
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
  get('/attempts/:attemptId/content', 'getAttemptContent', 'Nội dung đề của lượt đang làm', {
    description:
      'Chỉ chủ lượt làm, khi lượt còn in_progress và chưa hết giờ. Trả section, câu hỏi (prompt, options, stimulus) và đáp án đã lưu kèm version để dùng làm expectedVersion khi tự lưu tiếp. Không có khóa chấm, transcript hay guidance. Câu speaking trả mediaId thay cho value. answerable=false: loại câu chưa có định dạng đáp án (true_false_not_given, matching, short_answer). listeningMaxPlays: số lần nghe tối đa do app áp dụng.',
    data: ref('AssessmentContent'),
  }),
  put('/attempts/:attemptId/responses/:itemId', 'saveResponse', 'Tự lưu đáp án', {
    description:
      'Gửi value (multiple_choice, true_false_not_given: option ID; ordering: mảng option ID; matching: object { promptId: optionId }; short_answer, writing: văn bản) hoặc, với câu speaking, mediaId của bản ghi âm đã upload qua POST /pronunciation/media (purpose=assessment) và đã complete.',
    body: object({
      value: optional(responseValue),
      mediaId: optional(uuid),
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
  get('/attempts/:attemptId/review', 'getReviewPackage', 'Đọc bài viết và bản ghi âm cần chấm cho reviewer', {
    roles: ['reviewer'],
    data: ref('AssessmentReview'),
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
      feedback: optional(str(2000)),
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
