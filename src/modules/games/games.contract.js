import {
  array,
  bool,
  dateTime,
  get,
  integer,
  object,
  post,
  ref,
  requestId,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

const mode = values('matching', 'quiz');
const question = object({
  id: str(100),
  prompt: str(2000),
  options: array(object({ id: str(100), text: str(1000) })),
});

export const schemas = {
  GameSession: object({
    id: uuid,
    mode,
    status: str(40),
    expiresAt: dateTime,
    score: integer(0, 100),
    questions: array(question),
  }),
};

export const routes = [
  post('/sessions', 'startSession', 'Bắt đầu trò chơi', {
    body: object({ courseId: uuid, mode, clientRequestId: requestId }),
    data: ref('GameSession'),
  }),
  get('/sessions/:sessionId', 'getSession', 'Trạng thái trò chơi', { data: ref('GameSession') }),
  post('/sessions/:sessionId/answers', 'submitAnswer', 'Trả lời câu trò chơi', {
    body: object({ questionId: str(100), selectedId: str(100), clientRequestId: requestId }),
    data: object({ questionId: str(100), correct: bool, score: integer(0, 100), remainingQuestions: integer() }),
  }),
  post('/sessions/:sessionId/finish', 'finishSession', 'Kết thúc trò chơi', { data: ref('GameSession') }),
];
