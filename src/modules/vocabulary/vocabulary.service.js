import { notImplemented } from '../../shared/errors/app-error.js';

// Tra từ Trung/Anh/nghĩa Việt, phiên âm, ví dụ, audio, chủ đề và từ theo chủ đề.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Tra từ theo ngôn ngữ, chữ, phiên âm hoặc nghĩa.
export async function searchLexemes({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./vocabulary.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { getProfile } = await import('../users/users.service.js');
  const { languageCode, q, limit = 20, cursor } = input.query;
  // Same policy as imported normalized_text/normalized_pronunciation: NFC, single spaces, lower case.
  const text = q.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!text) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Invalid request data.', [{ field: 'query.q', message: 'Search text must not be blank' }]);
  }
  let after = null;
  if (cursor) {
    try {
      const { r, i } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      if (Number.isInteger(r) && r >= 0 && r <= 4 && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(i)) after = { rank: r, id: i };
    } catch { /* rejected below */ }
    if (!after) throw new AppError(422, 'VALIDATION_ERROR', 'Invalid request data.', [{ field: 'query.cursor', message: 'Invalid cursor' }]);
  }
  const { explanationLocale } = await getProfile({ user });
  const result = await createRepository().searchLexemes({ languageCode, text, after, limit, locale: explanationLocale });
  if (!result) throw new AppError(403, 'FEATURE_DISABLED', 'Vocabulary is not enabled for this language.');
  return {
    items: result.items,
    nextCursor: result.next ? Buffer.from(JSON.stringify({ r: result.next.rank, i: result.next.id })).toString('base64url') : null,
  };
}

// Lấy từ, nghĩa, ví dụ và media đã duyệt.
export async function getLexeme({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./vocabulary.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { getProfile } = await import('../users/users.service.js');
  const { explanationLocale } = await getProfile({ user });
  const lexeme = await createRepository().getLexeme({ lexemeId: input.params.lexemeId, locale: explanationLocale });
  // Unapproved content and disabled languages are indistinguishable from missing lexemes.
  if (!lexeme) throw new AppError(404, 'LEXEME_NOT_FOUND', 'Lexeme was not found.');
  return lexeme;
}

// Liệt kê chủ đề từ vựng.
export async function listTopics({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./vocabulary.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const topics = await createRepository().listTopics({ languageCode: input.query.languageCode });
  if (!topics) throw new AppError(403, 'FEATURE_DISABLED', 'Vocabulary is not enabled for this language.');
  return topics;
}

// Liệt kê từ theo chủ đề và ngôn ngữ.
export async function listTopicLexemes({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./vocabulary.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { getProfile } = await import('../users/users.service.js');
  const { limit = 20, cursor } = input.query;
  let afterPosition = 0;
  if (cursor) {
    try { afterPosition = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')).p; } catch { afterPosition = null; }
    if (!Number.isInteger(afterPosition) || afterPosition < 1) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Invalid request data.', [{ field: 'query.cursor', message: 'Invalid cursor' }]);
    }
  }
  const { explanationLocale } = await getProfile({ user });
  const result = await createRepository().listTopicLexemes({ topicId: input.params.topicId, afterPosition, limit, locale: explanationLocale });
  if (!result) throw new AppError(404, 'TOPIC_NOT_FOUND', 'Topic was not found.');
  return {
    items: result.items,
    nextCursor: result.nextPosition ? Buffer.from(JSON.stringify({ p: result.nextPosition })).toString('base64url') : null,
  };
}

// Liệt kê từ vựng liên kết với bài học.
export async function listLessonLexemes({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./vocabulary.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { getProfile } = await import('../users/users.service.js');
  const { explanationLocale } = await getProfile({ user });
  const result = await createRepository().listLessonLexemes({ lessonId: input.params.lessonId, userId: user.id, locale: explanationLocale });
  if (!result) throw new AppError(404, 'LESSON_NOT_FOUND', 'Lesson was not found.');
  if (!result.enrolled) throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to view its lessons.');
  if (!result.vocabularyEnabled) throw new AppError(403, 'FEATURE_DISABLED', 'Vocabulary is not enabled for this course.');
  return result.items;
}
