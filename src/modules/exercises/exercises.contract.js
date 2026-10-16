import {
  array,
  bool,
  dateTime,
  get,
  integer,
  nullable,
  number,
  object,
  optional,
  post,
  ref,
  requestId,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

const answerValue = { oneOf: [str(200), array(str(100), 100)] };

export const schemas = {
  Exercise: object({
    id: uuid,
    lessonId: uuid,
    type: values('ordering', 'multiple_choice', 'other'),
    skill: str(40),
    prompt: str(5000),
    options: optional(array(object({ id: str(100), text: str(1000), pinyin: optional(str(200)) }))),
    guidance: optional(str(5000)),
  }),
  AnswerResult: object({
    answerId: uuid,
    sessionId: uuid,
    exerciseId: uuid,
    correct: bool,
    completedSentence: nullable(str(5000)),
    explanation: nullable(str(5000)),
    answeredCount: integer(),
    totalCount: integer(),
    sessionStatus: str(40),
  }),
};

export const routes = [
  get('/lessons/:lessonId', 'listLessonExercises', 'Bài tập trong bài học', { data: array(ref('Exercise')) }),
  get('/attempts/:attemptId', 'getAttempt', 'Kết quả lượt làm bài', {
    data: object({
      id: uuid,
      lessonId: uuid,
      correctItems: integer(),
      totalItems: integer(),
      score: number(),
      submittedAt: dateTime,
    }),
  }),
  get('/:exerciseId', 'getExercise', 'Chi tiết bài tập', { data: ref('Exercise') }),
  post('/:exerciseId/attempts', 'submitAnswer', 'Nộp đáp án từng câu', {
    body: object({
      sessionId: uuid,
      contentVersion: integer(1),
      value: answerValue,
      clientRequestId: requestId,
      retryOfAnswerId: optional(uuid),
    }),
    data: ref('AnswerResult'),
  }),
  post('/lessons/:lessonId/attempts', 'submitLessonAttempt', 'Nộp toàn bài', {
    body: object({
      contentVersion: integer(1),
      clientRequestId: requestId,
      answers: array(object({ exerciseId: uuid, value: answerValue }), 100),
    }),
    data: object({
      attemptId: uuid,
      correctItems: integer(),
      totalItems: integer(),
      score: number(),
      completedAt: dateTime,
    }),
  }),
];
