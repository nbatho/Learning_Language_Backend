import {
  array,
  bool,
  dateTime,
  get,
  integer,
  nullable,
  object,
  optional,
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
  answer: {
    ...nullable(object({ selectedId: str(100), correct: bool })),
    description: 'First accepted answer; null while the question is unanswered.',
  },
  correctId: optional({ ...str(100), description: 'Only returned once the game is completed or expired.' }),
});

export const schemas = {
  GameSession: object({
    id: uuid,
    mode,
    status: values('in_progress', 'completed', 'expired'),
    expiresAt: dateTime,
    score: {
      ...integer(0, 100),
      description: 'round(100 × correct answers / all questions); while in progress, the score so far.',
    },
    questions: array(question),
  }),
};

export const routes = [
  post('/sessions', 'startSession', 'Bắt đầu trò chơi', {
    description:
      'Chọn ngẫu nhiên một chủ đề đã phát hành có ít nhất 2 từ được dạy trong các bài đã phát hành của khóa, tối đa 10 câu, 15 giây mỗi câu. quiz: tối đa 4 phương án mỗi câu; matching: mọi câu dùng chung ngân hàng nghĩa. Gửi lại cùng clientRequestId trả lại phiên cũ (200).',
    body: object({ courseId: uuid, mode, clientRequestId: requestId }),
    data: ref('GameSession'),
  }),
  get('/sessions/:sessionId', 'getSession', 'Trạng thái trò chơi', {
    description:
      'Phiên quá hạn được chốt expired khi đọc. Mỗi câu có answer (đáp án đầu tiên đã nhận); correctId chỉ trả khi phiên đã kết thúc. Phiên đã kết thúc vẫn xem được khi trò chơi bị tắt.',
    data: ref('GameSession'),
  }),
  post('/sessions/:sessionId/answers', 'submitAnswer', 'Trả lời câu trò chơi', {
    description:
      'Chỉ nhận đáp án đầu tiên của mỗi câu trong hạn giờ; trả lời đủ câu thì phiên tự completed. Gửi lại cùng clientRequestId và payload trả lại kết quả cũ.',
    body: object({ questionId: str(100), selectedId: str(100), clientRequestId: requestId }),
    data: object({ questionId: str(100), correct: bool, score: integer(0, 100), remainingQuestions: integer() }),
  }),
  post('/sessions/:sessionId/finish', 'finishSession', 'Kết thúc trò chơi', {
    description:
      'Chốt phiên sớm (câu chưa trả lời tính sai); quá hạn thì expired. Idempotent: phiên đã kết thúc trả nguyên trạng.',
    data: ref('GameSession'),
  }),
];
