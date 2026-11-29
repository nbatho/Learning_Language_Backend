import { createHash } from 'node:crypto';
import * as repository from './reviews.repository.js';
import { getLexeme } from '../vocabulary/vocabulary.repository.js';
import { withTransaction } from '../../database/transaction.js';
import { conflict, forbidden, notFound, validationError } from '../../shared/errors/app-error.js';
import { toPage, uuidCursor } from '../../shared/pagination.js';

// Flashcard và SRS: thẻ đến hạn, mức nhớ, lịch ôn, chống ghi trùng.
// `pool` is only passed by tests; routes use the shared pool.

// A failed card comes back in the same session instead of the next day.
export const RELEARN_MINUTES = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

// SM-2 on the 0–5 rating: below 3 is a lapse. Due times are server time, one day = 24 hours.
export function nextSchedule(card, rating, now) {
  const miss = 5 - rating;
  const easeFactor = Math.min(
    3,
    Math.max(1.3, Math.round((card.easeFactor + 0.1 - miss * (0.08 + miss * 0.02)) * 100) / 100),
  );
  if (rating < 3) {
    return {
      easeFactor,
      intervalDays: 0,
      repetitions: 0,
      wrongCount: card.wrongCount + 1,
      correctStreak: 0,
      dueAt: new Date(now.getTime() + RELEARN_MINUTES * 60 * 1000),
    };
  }
  const repetitions = card.repetitions + 1;
  const intervalDays = Math.min(
    365,
    repetitions === 1 ? 1 : repetitions === 2 ? 6 : Math.max(1, Math.round(card.intervalDays * easeFactor)),
  );
  return {
    easeFactor,
    intervalDays,
    repetitions,
    wrongCount: card.wrongCount,
    correctStreak: card.correctStreak + 1,
    dueAt: new Date(now.getTime() + intervalDays * DAY_MS),
  };
}

export function qualityOf(rating) {
  return rating <= 2 ? 'again' : ['hard', 'good', 'easy'][rating - 3];
}

async function requireAccess({ userId, languageCode, courseId }, db) {
  const access = await repository.getAccess({ userId, languageCode, courseId }, db);
  if (!access) throw notFound('Course was not found for this language.');
  if (!access.enrolled) throw forbidden('Enroll in this course to review its words.');
  if (!access.srsEnabled) throw forbidden('Flashcard review is not enabled.');
}

// Cards carry their word so a flashcard needs no extra GET /vocabulary/:lexemeId per card.
// A word that is no longer published comes back as lexeme: null instead of hiding the card.
async function withLexemes(userId, cards, db) {
  if (!cards.length) return cards;
  const locale = await repository.getExplanationLocale({ userId }, db);
  const lexemes = await getLexeme({ lexemeIds: [...new Set(cards.map((card) => card.lexemeId))], locale }, db);
  const byId = new Map(lexemes.map((lexeme) => [lexeme.id, lexeme]));
  return cards.map((card) => ({ ...card, lexeme: byId.get(card.lexemeId) ?? null }));
}

// Lấy thẻ đến hạn theo ngôn ngữ hoặc khóa học.
export async function listDueCards({ user, input, pool } = {}) {
  const filters = await reviewFilters(user.id, input.query, pool);
  const cards = await repository.listDueCards({ ...filters, limit: input.query.limit ?? 20 }, pool);
  return withLexemes(user.id, cards, pool);
}

async function reviewFilters(userId, { languageCode, courseId = null, topicId = null, state }, db) {
  await requireAccess({ userId, languageCode, courseId }, db);
  if (topicId) {
    const topic = await repository.getTopic({ topicId }, db);
    if (topic?.languageCode !== languageCode) throw notFound('Topic was not found for this language.');
  }
  return { userId, languageCode, courseId, topicId, state };
}

export async function getFilterOptions({ user, input, pool } = {}) {
  const { languageCode } = input.query;
  await requireAccess({ userId: user.id, languageCode }, pool);
  return repository.getFilterOptions({ userId: user.id, languageCode }, pool);
}

// Lưu mức nhớ và cập nhật lịch SRS trong transaction.
// Idempotency is checked before the version, so a retried success replays its stored result.
export async function submitReview({ user, input, pool } = {}) {
  const { cardId, rating, expectedVersion, clientRequestId, courseId = null } = input.body;
  const payloadHash = createHash('sha256')
    .update(JSON.stringify({ cardId, courseId, expectedVersion, rating }))
    .digest('hex');
  try {
    return await withTransaction(async (client) => {
      const card = await repository.lockCard({ userId: user.id, cardId }, client);
      const previous = await repository.findReviewEvent({ userId: user.id, clientRequestId }, client);
      if (previous) {
        if (previous.payloadHash !== payloadHash) throw idempotencyConflict();
        return previous.result;
      }
      if (!card) throw notFound('Review card was not found.');
      await requireAccess({ userId: user.id, languageCode: card.languageCode, courseId }, client);
      if (courseId && !(await repository.lexemeInCourse({ lexemeId: card.lexemeId, courseId }, client))) {
        throw validationError('This card is not part of the course.');
      }
      if (card.version !== expectedVersion) {
        throw conflict('The card was reviewed elsewhere. Reload it and try again.');
      }
      return repository.submitReview(
        {
          userId: user.id,
          card,
          next: nextSchedule(card, rating, card.now),
          courseId,
          clientRequestId,
          payloadHash,
          quality: qualityOf(rating),
        },
        client,
      );
    }, pool);
  } catch (error) {
    // Same clientRequestId racing on another card: the unique index wins.
    if (error?.code === '23505') throw idempotencyConflict();
    throw error;
  }
}

function idempotencyConflict() {
  return conflict('This clientRequestId was already used for a different review.');
}

// Lấy lịch và thống kê ôn tập của người dùng.
export async function getReviewSchedule({ user, input, pool } = {}) {
  const filters = await reviewFilters(user.id, input.query, pool);
  const limit = input.query.summaryOnly === 'true' ? 0 : 50;
  const schedule = await repository.getReviewSchedule({ ...filters, limit }, pool);
  return { ...schedule, cards: await withLexemes(user.id, schedule.cards, pool) };
}

// Thêm thẻ từ một chủ đề, giữ nguyên lịch thẻ đã có.
export async function addCardsFromTopic({ user, input, pool } = {}) {
  const { topicId } = input.params;
  const { courseId = null } = input.body ?? {};
  const topic = await repository.getTopic({ topicId }, pool);
  if (!topic) throw notFound('Topic was not found.');
  await requireAccess({ userId: user.id, languageCode: topic.languageCode, courseId }, pool);
  return repository.addCardsFromTopic({ userId: user.id, topicId }, pool);
}

// Quản lý thẻ: danh sách lọc theo trạng thái, mới thêm trước.
export async function listCards({ user, input, pool } = {}) {
  const { languageCode, courseId = null, state = null, limit = 20, cursor } = input.query;
  const after = uuidCursor(cursor);
  await requireAccess({ userId: user.id, languageCode, courseId }, pool);
  const rows = await repository.listCards({ userId: user.id, languageCode, courseId, state, after, limit }, pool);
  const { items, nextCursor } = toPage(rows, limit);
  return { items: await withLexemes(user.id, items, pool), nextCursor };
}

// Thêm một từ vào ôn tập. Thêm lại từ đã có thẻ trả thẻ đó (created: false), giữ nguyên lịch ôn.
// courseId chỉ kiểm tra ghi danh và cờ SRS của khóa; từ không cần thuộc bài học của khóa.
export async function addCard({ user, input, pool } = {}) {
  const { lexemeId, courseId = null } = input.body;
  const lexeme = await repository.getLexemeLanguage({ lexemeId }, pool);
  if (!lexeme) throw notFound('Word was not found.');
  await requireAccess({ userId: user.id, languageCode: lexeme.languageCode, courseId }, pool);
  const { card, created } = await repository.addCard(
    { userId: user.id, lexemeId: lexeme.id, languageCode: lexeme.languageCode },
    pool,
  );
  const [withWord] = await withLexemes(user.id, [card], pool);
  return { card: withWord, created };
}

// Xóa thẻ cùng lịch sử ôn của nó. Thẻ của người khác coi như không tồn tại.
export async function deleteCard({ user, input, pool } = {}) {
  const deleted = await repository.deleteCard({ userId: user.id, cardId: input.params.cardId }, pool);
  if (!deleted) throw notFound('Review card was not found.');
  return { success: true };
}
