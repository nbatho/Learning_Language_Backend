import {
  array,
  dateTime,
  get,
  integer,
  object,
  optional,
  page,
  pageFields,
  post,
  receipt,
  ref,
  requestId,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

const skill = values('writing', 'speaking');
const promptList = { query: object({ courseId: uuid, ...pageFields }), data: page(ref('PracticePrompt')) };

export const schemas = {
  PracticePrompt: object({ id: uuid, lessonId: uuid, skill, prompt: str(10000), guidance: optional(str(10000)) }),
  PracticeSession: object({
    id: uuid,
    lessonId: uuid,
    contentVersion: integer(1),
    status: values('in_progress', 'completed', 'abandoned'),
    exerciseIds: array(uuid),
    answeredExerciseIds: array(uuid),
    latestAnswerIds: optional({ type: 'object', additionalProperties: uuid }),
    correctCount: integer(),
    totalCount: integer(),
  }),
};

export const routes = [
  get('/writing-prompts', 'listWritingPrompts', 'Đề tự luyện Writing', promptList),
  get('/speaking-prompts', 'listSpeakingPrompts', 'Đề tự luyện Speaking', promptList),
  post('/sessions', 'startPracticeSession', 'Mở hoặc khôi phục phiên luyện', {
    body: object({ lessonId: uuid, contentVersion: integer(1), clientRequestId: requestId }),
    data: ref('PracticeSession'),
  }),
  get('/sessions/:sessionId', 'getPracticeSession', 'Chi tiết phiên luyện', { data: ref('PracticeSession') }),
  post('/sessions/:sessionId/abandon', 'abandonPracticeSession', 'Hủy phiên luyện', { data: ref('PracticeSession') }),
  post('/self-practice', 'recordSelfPractice', 'Ghi nhận tự luyện', {
    body: object({
      promptId: uuid,
      skill,
      practicedAt: dateTime,
      durationSeconds: integer(0, 86400),
      clientRequestId: requestId,
    }),
    data: receipt,
  }),
];
