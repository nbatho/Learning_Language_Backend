import {
  confirmation,
  dateTime,
  del,
  get,
  integer,
  language,
  nullable,
  object,
  optional,
  page,
  pageFields,
  patch,
  post,
  ref,
  requestId,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

const sessionStatus = values('active', 'archived');

export const schemas = {
  ChatSession: object({
    id: uuid,
    languageCode: language,
    courseId: nullable(uuid),
    title: { type: 'string', maxLength: 120 },
    status: sessionStatus,
    messageCount: integer(),
    lastMessageAt: dateTime,
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
  ChatMessage: object({
    id: uuid,
    sessionId: uuid,
    sequenceNo: integer(1),
    role: values('user', 'assistant'),
    content: str(8000),
    replyToMessageId: nullable(uuid),
    createdAt: dateTime,
  }),
  ChatReplyResult: object({
    session: ref('ChatSession'),
    userMessage: ref('ChatMessage'),
    assistantMessage: ref('ChatMessage'),
  }),
};

export const routes = [
  get('/current', 'getCurrentSession', 'Lấy hoặc tạo phiên chatbot đang hoạt động gần nhất theo ngôn ngữ', {
    query: object({ languageCode: language, courseId: optional(uuid) }),
    data: ref('ChatSession'),
  }),
  get('/sessions', 'listSessions', 'Danh sách phiên hội thoại chatbot của người học', {
    query: object({
      languageCode: optional(language),
      status: optional(sessionStatus),
      ...pageFields,
    }),
    data: page(ref('ChatSession')),
  }),
  post('/sessions', 'createSession', 'Tạo phiên hội thoại chatbot mới', {
    status: 201,
    body: object({
      languageCode: language,
      courseId: optional(uuid),
      title: optional(str(120)),
    }),
    data: ref('ChatSession'),
  }),
  get('/sessions/:sessionId/messages', 'listMessages', 'Lấy lịch sử tin nhắn trong phiên hội thoại', {
    query: object({
      order: optional(values('asc', 'desc')),
      ...pageFields,
    }),
    data: page(ref('ChatMessage')),
  }),
  post('/sessions/:sessionId/messages', 'sendMessage', 'Gửi tin nhắn tới gia sư AI và nhận phản hồi', {
    status: 201,
    body: object({
      content: str(2000),
      clientRequestId: optional(requestId),
    }),
    data: ref('ChatReplyResult'),
  }),
  patch('/sessions/:sessionId', 'updateSession', 'Đổi tiêu đề hoặc lưu trữ phiên hội thoại', {
    body: object({
      title: optional(str(120)),
      status: optional(sessionStatus),
    }),
    data: ref('ChatSession'),
  }),
  del('/sessions/:sessionId', 'deleteSession', 'Xóa phiên hội thoại chatbot', {
    data: confirmation,
  }),
];
