import { forbidden, notFound, validationError } from '../../shared/errors/app-error.js';
import { getProfile } from '../users/users.service.js';
import * as repository from './vocabulary.repository.js';
import { isFeatureEnabled } from '../features/feature-catalog.js';

// Tra từ Trung/Anh/nghĩa Việt, phiên âm, ví dụ, audio, chủ đề và từ theo chủ đề.

const featureDisabled = () => forbidden('Vocabulary is not enabled for this language.');

export async function scanImage({ languageCode, courseId = null, image }, recognize) {
  const flags = await repository.getLookupFeatures({ languageCode, courseId });
  if (
    !flags ||
    !['vocabulary', 'ocr'].every((code) => isFeatureEnabled(code, flags.capabilities, flags.featureFlags ?? {}))
  ) {
    throw forbidden('OCR is not enabled for this language or course.');
  }
  return recognize(image);
}

// Tra từ theo ngôn ngữ, chữ, phiên âm hoặc nghĩa.
export async function searchLexemes({ user, input }) {
  const { languageCode, q, limit = 20, cursor } = input.query;
  // Match imported normalized_text, including English typographic apostrophes.
  const queryText = languageCode === 'en' ? q.replace(/[‘’]/g, "'") : q;
  const text = queryText.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!text) throw invalidQuery('query.q', 'Search text must not be blank');
  // PostgreSQL text cannot hold NUL; reject it here instead of failing in the query.
  if (text.includes('\0')) throw invalidQuery('query.q', 'Search text must not contain NUL characters');
  // Pinyin gõ có dấu thanh, tách âm tiết, số thanh hay ü/v vẫn khớp khóa phiên âm lúc import.
  const pronunciation = languageCode === 'zh' ? pinyinKey(text) : text;
  let after = null;
  if (cursor) {
    const { r, i } = decodeCursor(cursor) ?? {};
    if (!Number.isInteger(r) || r < 0 || r > 4 || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(i)) {
      throw invalidQuery('query.cursor', 'Invalid cursor');
    }
    after = { rank: r, id: i };
  }
  const { explanationLocale } = await getProfile({ user });
  const result = await repository.searchLexemes({
    languageCode,
    text,
    pronunciation,
    after,
    limit,
    locale: explanationLocale,
  });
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
    // learning_topic_lexemes.position is int4; larger values would fail in PostgreSQL.
    if (!Number.isInteger(afterPosition) || afterPosition < 1 || afterPosition > 2147483647) {
      throw invalidQuery('query.cursor', 'Invalid cursor');
    }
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

// Same key as normalizePinyin in scripts/lib/cedict.js: no tone marks, spaces or apostrophes, ü folds to u.
// Also drops tone numbers ("xue2 xi2") and reads v as ü. Text without Latin letters or digits has no key.
function pinyinKey(text) {
  const decomposed = text.normalize('NFD');
  // Chữ/dấu chỉ tiếng Việt có (đ, mũ, ngã, trăng, hỏi, móc, nặng) → đang tra nghĩa Việt, không phải pinyin.
  // Text is NFD, so each combining mark is its own code point and matching any single one is intended.
  // eslint-disable-next-line no-misleading-character-class
  if (/[đ\u0302\u0303\u0306\u0309\u031b\u0323]/u.test(decomposed)) return null;
  const key = decomposed
    .replace(/\p{M}/gu, '')
    .replace(/([a-z])[1-5]/g, '$1')
    .replace(/v/g, 'u')
    .replace(/[^a-z0-9]/g, '');
  return key || null;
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
