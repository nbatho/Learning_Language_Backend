import {
  get,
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

export const schemas = {
  PronunciationTask: object({ id: uuid, lessonId: uuid, text: str(5000), audioUrl: nullable(str(2048)) }),
  PronunciationAttempt: object({
    id: uuid,
    taskId: uuid,
    status: values('pending', 'processing', 'completed', 'failed'),
    feedback: nullable(str(10000)),
    score: nullable(number()),
  }),
};

export const routes = [
  get('/tasks', 'listTasks', 'Câu luyện phát âm', {
    query: object({ lessonId: uuid, ...pageFields }),
    data: page(ref('PronunciationTask')),
  }),
  get('/tasks/:taskId', 'getTask', 'Chi tiết câu phát âm', { data: ref('PronunciationTask') }),
  get('/attempts', 'listAttempts', 'Lịch sử phát âm', {
    query: object({ taskId: optional(uuid), ...pageFields }),
    data: page(ref('PronunciationAttempt')),
  }),
  post('/attempts', 'createAttempt', 'Tạo lượt phát âm', {
    body: object({ taskId: uuid, mediaId: uuid, clientRequestId: requestId }),
    data: ref('PronunciationAttempt'),
  }),
  get('/attempts/:attemptId', 'getAttempt', 'Trạng thái lượt phát âm', { data: ref('PronunciationAttempt') }),
];
