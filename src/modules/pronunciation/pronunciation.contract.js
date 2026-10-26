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
  page,
  pageFields,
  post,
  ref,
  requestId,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

// Điểm 0–100 theo hợp đồng dự kiến; adapter bộ chấm quy đổi về thang này.
const score = number(0, 100);
const metrics = object({ overall: score, accuracy: score, fluency: score, completeness: score });
const wordFeedback = object({
  word: str(200),
  accuracy: score,
  errorType: values('none', 'mispronunciation', 'omission', 'insertion'),
});
// Matches the CHECK constraints on learning_media_objects.
const audioType = values('audio/mp4', 'audio/aac');

export const schemas = {
  PronunciationTask: object({
    id: uuid,
    exerciseId: uuid,
    lessonId: uuid,
    courseId: uuid,
    languageCode: language,
    referenceText: str(5000),
    sampleAudioUrl: str(2048),
  }),
  // Chưa có bộ chấm: lượt mới ở 'pending', các trường kết quả là null cho tới khi bộ chấm ghi vào.
  PronunciationAttempt: object({
    id: uuid,
    taskId: uuid,
    mediaId: uuid,
    status: values('pending', 'processing', 'completed', 'failed'),
    transcript: nullable(str(10000)),
    score: nullable(score),
    metrics: nullable(metrics),
    wordFeedback: nullable(array(wordFeedback, 500)),
    errorCode: nullable(str(80)),
    createdAt: dateTime,
    completedAt: nullable(dateTime),
  }),
  // uploadUrl chỉ có khi media còn 'pending'; client PUT file lên URL này rồi gọi /complete.
  PronunciationMedia: object({
    id: uuid,
    status: values('pending', 'ready', 'rejected', 'deleted'),
    contentType: audioType,
    sizeBytes: integer(1, 10485760),
    durationMs: integer(1, 300000),
    uploadUrl: nullable(str(4096)),
    expiresAt: dateTime,
  }),
};

export const routes = [
  get('/tasks', 'listTasks', 'Câu luyện phát âm', {
    query: object({ lessonId: uuid, ...pageFields }),
    data: page(ref('PronunciationTask')),
  }),
  get('/tasks/:taskId', 'getTask', 'Chi tiết câu phát âm', { data: ref('PronunciationTask') }),
  post('/media', 'createMedia', 'Xin upload audio phát âm', {
    status: 201,
    body: object({
      contentType: audioType,
      sizeBytes: integer(1, 10485760),
      durationMs: integer(1, 300000),
      consent: { type: 'boolean', const: true },
      clientRequestId: requestId,
    }),
    data: ref('PronunciationMedia'),
  }),
  post('/media/:mediaId/complete', 'completeMedia', 'Xác nhận đã upload audio', { data: ref('PronunciationMedia') }),
  get('/attempts', 'listAttempts', 'Lịch sử phát âm', {
    query: object({ taskId: optional(uuid), ...pageFields }),
    data: page(ref('PronunciationAttempt')),
  }),
  post('/attempts', 'createAttempt', 'Tạo lượt phát âm', {
    status: 202,
    body: object({ taskId: uuid, mediaId: uuid, clientRequestId: requestId }),
    data: ref('PronunciationAttempt'),
  }),
  get('/attempts/:attemptId', 'getAttempt', 'Trạng thái lượt phát âm', { data: ref('PronunciationAttempt') }),
];
