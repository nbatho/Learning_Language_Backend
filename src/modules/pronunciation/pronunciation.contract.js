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

// Điểm 0–100; adapter bộ chấm (Azure) quy đổi về thang này.
const score = number(0, 100);
const metrics = object({ overall: score, accuracy: score, fluency: score, completeness: score });
const wordFeedback = object({
  word: str(200),
  accuracy: score,
  errorType: values('none', 'mispronunciation', 'omission', 'insertion'),
});
// Azure Speech chấm WAV PCM 16 kHz mono, tối đa 30 giây. mp4/aac chỉ còn ở các upload cũ (migration 012).
const uploadType = values('audio/wav');
const storedType = values('audio/wav', 'audio/mp4', 'audio/aac');
// Pronunciation recordings are at most 30 s (checked by the service); assessment speaking answers up to 5 min.
const maxDurationMs = 300000;

// Shapes the grader must produce; saveEvaluation validates against the same schemas.
export const evaluation = { metrics, wordFeedback };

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
  // Lượt mới ở 'pending'; worker chấm chuyển sang 'completed' (có điểm) hoặc 'failed' (có errorCode).
  // Kết quả chỉ đến từ bộ chấm thật: khi chưa chấm, transcript/score/metrics/wordFeedback là null.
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
    purpose: values('pronunciation', 'assessment'),
    status: values('pending', 'ready', 'rejected', 'deleted'),
    contentType: storedType,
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
    description:
      'purpose mặc định pronunciation (tối đa 30 giây, dùng cho POST /attempts). purpose=assessment dùng cho câu speaking của bài kiểm tra (tối đa 5 phút): upload, gọi /media/{mediaId}/complete, rồi gửi mediaId qua PUT /assessments/attempts/{attemptId}/responses/{itemId}. File phải được nộp trước expiresAt (24 giờ).',
    status: 201,
    body: object({
      contentType: uploadType,
      sizeBytes: integer(1, 10485760),
      durationMs: integer(1, maxDurationMs),
      consent: { type: 'boolean', const: true },
      clientRequestId: requestId,
      purpose: optional(values('pronunciation', 'assessment')),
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
