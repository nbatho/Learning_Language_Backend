import { withTransaction } from '../../database/transaction.js';
import { AppError, conflict, notFound, unavailable, validationError } from '../../shared/errors/app-error.js';
import { getProfile } from '../users/users.service.js';
import {
  MAX_CONTEXT_MESSAGES,
  buildSystemPrompt,
  decodeCursor,
  deriveSessionTitle,
  encodeCursor,
  trimContextMessages,
} from './chat.helpers.js';
import * as repository from './chat.repository.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_DAILY_LIMIT = 100;

const sessionNotFound = () => notFound('Chat session was not found.');
const invalidField = (field, message) => validationError('Invalid request data.', [{ field, message }]);

function formatSession(row) {
  return {
    id: row.id,
    languageCode: row.languageCode,
    courseId: row.courseId,
    title: row.title,
    status: row.status,
    messageCount: row.messageCount,
    lastMessageAt: row.lastMessageAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function cleanTextField(value, field, { allowBlank = false } = {}) {
  if (value.includes('\0')) throw invalidField(field, 'Must not contain NUL characters');
  const trimmed = value.trim();
  if (!allowBlank && !trimmed) throw invalidField(field, 'Must not be blank');
  return trimmed;
}

async function ensureLanguageAndCourse({ languageCode, courseId }) {
  const enabled = await repository.isLanguageEnabled({ languageCode });
  if (!enabled) throw notFound('Language was not found.');
  if (courseId) {
    const course = await repository.findPublishedCourse({ courseId, languageCode });
    if (!course) throw notFound('Course was not found.');
  }
}

// Lấy phiên hội thoại đang hoạt động gần nhất theo ngôn ngữ, hoặc tự tạo nếu chưa có.
export async function getCurrentSession({ user, input }) {
  const { languageCode, courseId = null } = input.query;
  await ensureLanguageAndCourse({ languageCode, courseId });
  const existing = await repository.findLatestActiveSession({ userId: user.id, languageCode, courseId });
  if (existing) return existing;
  return repository.createSession({ userId: user.id, languageCode, courseId, title: '' });
}

// Danh sách phiên hội thoại của người học (phân trang cursor).
export async function listSessions({ user, input }) {
  const { languageCode = null, status = null, limit = 20, cursor } = input.query;
  let after = null;
  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (
      !decoded ||
      typeof decoded.t !== 'string' ||
      Number.isNaN(Date.parse(decoded.t)) ||
      typeof decoded.i !== 'string' ||
      !UUID_PATTERN.test(decoded.i)
    ) {
      throw invalidField('query.cursor', 'Invalid cursor');
    }
    after = { t: decoded.t, i: decoded.i.toLowerCase() };
  }
  const rows = await repository.listSessions({ userId: user.id, languageCode, status, after, limit });
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last ? encodeCursor({ t: new Date(last.lastMessageAt).toISOString(), i: last.id }) : null,
  };
}

// Tạo phiên hội thoại mới.
export async function createSession({ user, input }) {
  const { languageCode, courseId = null, title } = input.body;
  const cleanTitle = title === undefined ? '' : cleanTextField(title, 'body.title', { allowBlank: true });
  await ensureLanguageAndCourse({ languageCode, courseId });
  return repository.createSession({ userId: user.id, languageCode, courseId, title: cleanTitle });
}

// Lịch sử tin nhắn của một phiên hội thoại.
export async function listMessages({ user, input }) {
  const { sessionId } = input.params;
  const { order = 'asc', limit = 30, cursor } = input.query;
  let afterSequence = null;
  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (!decoded || !Number.isInteger(decoded.s) || decoded.s < 1 || decoded.s > 2147483647) {
      throw invalidField('query.cursor', 'Invalid cursor');
    }
    afterSequence = decoded.s;
  }
  const session = await repository.findUserSession({ sessionId, userId: user.id });
  if (!session) throw sessionNotFound();
  const rows = await repository.listMessages({
    sessionId,
    userId: user.id,
    order,
    afterSequence,
    limit,
  });
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor({ s: last.sequenceNo }) : null,
  };
}

// Gửi tin nhắn người học, gọi AI ngoài transaction, rồi lưu cặp user/assistant trong transaction ngắn.
export async function sendMessage({ user, input, aiClient, dailyLimit = DEFAULT_DAILY_LIMIT }) {
  if (!aiClient || typeof aiClient.generateReply !== 'function') {
    throw unavailable('AI chatbot is not configured.');
  }
  const { sessionId } = input.params;
  const content = cleanTextField(input.body.content, 'body.content');
  const clientRequestId =
    input.body.clientRequestId === undefined
      ? null
      : cleanTextField(input.body.clientRequestId, 'body.clientRequestId');

  const session = await repository.findUserSession({ sessionId, userId: user.id });
  if (!session) throw sessionNotFound();
  if (session.status !== 'active') {
    throw conflict('Archived chat sessions cannot receive new messages.');
  }

  if (clientRequestId) {
    const existing = await repository.findExchangeByClientRequestId({
      sessionId,
      userId: user.id,
      clientRequestId,
    });
    if (existing) {
      if (existing.userMessage.content !== content) {
        throw conflict('Request ID was already used with a different message.');
      }
      if (existing.assistantMessage) {
        return {
          session: formatSession(session),
          userMessage: existing.userMessage,
          assistantMessage: existing.assistantMessage,
        };
      }
    }
  }

  const usedToday = await repository.countUserMessagesLast24h({ userId: user.id });
  if (usedToday >= dailyLimit) {
    throw new AppError(429, 'Daily chat message limit reached. Please try again tomorrow.');
  }

  const profile = await getProfile({ user });
  const recent = await repository.listRecentContextMessages({
    sessionId,
    userId: user.id,
    limit: MAX_CONTEXT_MESSAGES,
  });
  const contextMessages = trimContextMessages([...recent, { role: 'user', content }]);
  const courseContext = session.courseTitle
    ? { title: session.courseTitle, levelLabel: session.courseLevelLabel, targetBand: session.courseTargetBand }
    : null;
  const systemPrompt = buildSystemPrompt({
    languageCode: session.languageCode,
    explanationLocale: profile.explanationLocale,
    course: courseContext,
  });

  // Never hold a DB transaction or pool connection while waiting for an external AI call.
  const reply = await aiClient.generateReply({ systemPrompt, messages: contextMessages });

  return withTransaction(async (client) => {
    const locked = await repository.lockUserSession({ sessionId, userId: user.id }, client);
    if (!locked) throw sessionNotFound();
    if (locked.status !== 'active') {
      throw conflict('Archived chat sessions cannot receive new messages.');
    }

    if (clientRequestId) {
      const existing = await repository.findExchangeByClientRequestId(
        { sessionId, userId: user.id, clientRequestId },
        client,
      );
      if (existing) {
        if (existing.userMessage.content !== content) {
          throw conflict('Request ID was already used with a different message.');
        }
        if (existing.assistantMessage) {
          return {
            session: locked,
            userMessage: existing.userMessage,
            assistantMessage: existing.assistantMessage,
          };
        }
      }
    }

    const userSeq = locked.messageCount + 1;
    const assistantSeq = locked.messageCount + 2;
    const userMessage = await repository.insertMessage(
      {
        sessionId,
        userId: user.id,
        sequenceNo: userSeq,
        role: 'user',
        content,
        clientRequestId,
      },
      client,
    );
    const assistantMessage = await repository.insertMessage(
      {
        sessionId,
        userId: user.id,
        sequenceNo: assistantSeq,
        role: 'assistant',
        content: reply.text,
        replyToMessageId: userMessage.id,
        model: reply.model ?? null,
        promptTokens: reply.promptTokens ?? null,
        completionTokens: reply.completionTokens ?? null,
        latencyMs: reply.latencyMs ?? null,
      },
      client,
    );
    const title = locked.title || deriveSessionTitle(content);
    const updatedSession = await repository.touchSessionAfterExchange(
      {
        sessionId,
        userId: user.id,
        messageCount: assistantSeq,
        lastMessageAt: assistantMessage.createdAt,
        title,
      },
      client,
    );
    return { session: updatedSession, userMessage, assistantMessage };
  });
}

// Đổi tiêu đề hoặc lưu trữ / mở lại phiên hội thoại.
export async function updateSession({ user, input }) {
  const { sessionId } = input.params;
  const { title, status } = input.body;
  if (title === undefined && status === undefined) {
    throw validationError('Provide at least one field to update.');
  }
  const cleanTitle = title === undefined ? undefined : cleanTextField(title, 'body.title', { allowBlank: true });
  const updated = await repository.updateSession({
    sessionId,
    userId: user.id,
    title: cleanTitle,
    status,
  });
  if (!updated) throw sessionNotFound();
  return updated;
}

// Xóa mềm phiên hội thoại của người học.
export async function deleteSession({ user, input }) {
  const deleted = await repository.softDeleteSession({
    sessionId: input.params.sessionId,
    userId: user.id,
  });
  if (!deleted) throw sessionNotFound();
  return { success: true };
}
