import { forbidden, notFound, validationError } from '../../shared/errors/app-error.js';
import { getProfile } from '../users/users.service.js';
import * as repository from './vocabulary.repository.js';

// Tra từ Trung/Anh/nghĩa Việt, phiên âm, ví dụ, audio, chủ đề và từ theo chủ đề.

const featureDisabled = () => forbidden('Vocabulary is not enabled for this language.');

// Tra từ theo ngôn ngữ, chữ, phiên âm hoặc nghĩa.
export async function searchLexemes({ user, input }) {
  const { languageCode, q, limit = 20, cursor } = input.query;
  // Same policy as imported normalized_text/normalized_pronunciation: NFC, single spaces, lower case.
  const text = q.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!text) throw invalidQuery('query.q', 'Search text must not be blank');
  let after = null;
  if (cursor) {
    const { r, i } = decodeCursor(cursor) ?? {};
    if (!Number.isInteger(r) || r < 0 || r > 4 || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(i)) {
      throw invalidQuery('query.cursor', 'Invalid cursor');
    }
    after = { rank: r, id: i };
  }
  const { explanationLocale } = await getProfile({ user });
  const result = await repository.searchLexemes({ languageCode, text, after, limit, locale: explanationLocale });
  if (!result) throw featureDisabled();
  return {
    items: result.items,
    nextCursor: result.next ? encodeCursor({ r: result.next.rank, i: result.next.id }) : null,
  };
}

// Lấy từ, nghĩa, ví dụ và media đã duyệt.
export async function getLexeme({ user, input }) {
  const { explanationLocale } = await getProfile({ user });
  const lexeme = await repository.getLexeme({ lexemeId: input.params.lexemeId, locale: explanationLocale });
  // Unapproved content and disabled languages are indistinguishable from missing lexemes.
  if (!lexeme) throw notFound('Lexeme was not found.');
  return lexeme;
}

// Liệt kê chủ đề từ vựng.
export async function listTopics({ input }) {
  const topics = await repository.listTopics({ languageCode: input.query.languageCode });
  if (!topics) throw featureDisabled();
  return topics;
}

// Liệt kê từ theo chủ đề và ngôn ngữ.
export async function listTopicLexemes({ user, input }) {
  const { limit = 20, cursor } = input.query;
  let afterPosition = 0;
  if (cursor) {
    afterPosition = decodeCursor(cursor)?.p;
    if (!Number.isInteger(afterPosition) || afterPosition < 1) throw invalidQuery('query.cursor', 'Invalid cursor');
  }
  const { explanationLocale } = await getProfile({ user });
  const result = await repository.listTopicLexemes({
    topicId: input.params.topicId,
    afterPosition,
    limit,
    locale: explanationLocale,
  });
  if (!result) throw notFound('Topic was not found.');
  return {
    items: result.items,
    nextCursor: result.nextPosition ? encodeCursor({ p: result.nextPosition }) : null,
  };
}

// Liệt kê từ vựng liên kết với bài học.
export async function listLessonLexemes({ user, input }) {
  const { explanationLocale } = await getProfile({ user });
  const result = await repository.listLessonLexemes({
    lessonId: input.params.lessonId,
    userId: user.id,
    locale: explanationLocale,
  });
  if (!result) throw notFound('Lesson was not found.');
  if (!result.enrolled) throw forbidden('Enroll in this course to view its lessons.');
  if (!result.vocabularyEnabled) throw forbidden('Vocabulary is not enabled for this course.');
  return result.items;
}

// Opaque cursors: base64url JSON. decodeCursor returns undefined for anything malformed.
const encodeCursor = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function decodeCursor(cursor) {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}

const invalidQuery = (field, message) => validationError('Invalid request data.', [{ field, message }]);
