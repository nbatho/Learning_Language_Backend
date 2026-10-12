import { createHash } from 'node:crypto';
import { createRepository } from './reviews.repository.js';
import { withTransaction } from '../../database/transaction.js';
import { AppError } from '../../shared/errors/app-error.js';

// Flashcard và SRS: thẻ đến hạn, mức nhớ, lịch ôn, chống ghi trùng.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// `pool` is only passed by tests; routes use the shared pool.

// A failed card comes back in the same session instead of the next day.
export const RELEARN_MINUTES = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

// SM-2 on the 0–5 rating: below 3 is a lapse. Due times are server time, one day = 24 hours.
export function nextSchedule(card, rating, now) {
  const miss = 5 - rating;
  const easeFactor = Math.min(3, Math.max(1.3, Math.round((card.easeFactor + 0.1 - miss * (0.08 + miss * 0.02)) * 100) / 100));
  if (rating < 3) {
    return { easeFactor, intervalDays: 0, repetitions: 0, wrongCount: card.wrongCount + 1, correctStreak: 0,
      dueAt: new Date(now.getTime() + RELEARN_MINUTES * 60 * 1000) };
  }
  const repetitions = card.repetitions + 1;
  const intervalDays = Math.min(365, repetitions === 1 ? 1 : repetitions === 2 ? 6 : Math.max(1, Math.round(card.intervalDays * easeFactor)));
  return { easeFactor, intervalDays, repetitions, wrongCount: card.wrongCount, correctStreak: card.correctStreak + 1,
    dueAt: new Date(now.getTime() + intervalDays * DAY_MS) };
}

export function qualityOf(rating) {
  return rating <= 2 ? 'again' : ['hard', 'good', 'easy'][rating - 3];
}

async function requireAccess(repository, { userId, languageCode, courseId }) {
  const access = await repository.getAccess({ userId, languageCode, courseId });
  if (!access) throw new AppError(404, 'COURSE_NOT_FOUND', 'Course was not found for this language.');
  if (!access.enrolled) throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to review its words.');
  if (!access.srsEnabled) throw new AppError(403, 'FEATURE_DISABLED', 'Flashcard review is not enabled.');
}

// Lấy thẻ đến hạn theo ngôn ngữ hoặc khóa học.
export async function listDueCards({ user, input, pool } = {}) {
  const { languageCode, courseId = null, limit = 20 } = input.query;
  const repository = createRepository(pool);
  await requireAccess(repository, { userId: user.id, languageCode, courseId });
  return repository.listDueCards({ userId: user.id, languageCode, courseId, limit });
}

// Lưu mức nhớ và cập nhật lịch SRS trong transaction.
// Idempotency is checked before the version, so a retried success replays its stored result.
export async function submitReview({ user, input, pool } = {}) {
  const { cardId, rating, expectedVersion, clientRequestId, courseId = null } = input.body;
  const payloadHash = createHash('sha256')
    .update(JSON.stringify({ cardId, courseId, expectedVersion, rating })).digest('hex');
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      const card = await repository.lockCard({ userId: user.id, cardId });
      const previous = await repository.findReviewEvent({ userId: user.id, clientRequestId });
      if (previous) {
        if (previous.payloadHash !== payloadHash) throw idempotencyConflict();
        return previous.result;
      }
      if (!card) throw new AppError(404, 'CARD_NOT_FOUND', 'Review card was not found.');
      await requireAccess(repository, { userId: user.id, languageCode: card.languageCode, courseId });
      if (courseId && !await repository.lexemeInCourse({ lexemeId: card.lexemeId, courseId })) {
        throw new AppError(422, 'CARD_NOT_IN_COURSE', 'This card is not part of the course.');
      }
      if (card.version !== expectedVersion) {
        throw new AppError(409, 'VERSION_CONFLICT', 'The card was reviewed elsewhere. Reload it and try again.');
      }
      return repository.submitReview({ userId: user.id, card, next: nextSchedule(card, rating, card.now), courseId,
        clientRequestId, payloadHash, quality: qualityOf(rating) });
    }, pool);
  } catch (error) {
    // Same clientRequestId racing on another card: the unique index wins.
    if (error?.code === '23505') throw idempotencyConflict();
    throw error;
  }
}

function idempotencyConflict() {
  return new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This clientRequestId was already used for a different review.');
}

// Lấy lịch và thống kê ôn tập của người dùng.
export async function getReviewSchedule({ user, input, pool } = {}) {
  const { languageCode, courseId = null } = input.query;
  const repository = createRepository(pool);
  await requireAccess(repository, { userId: user.id, languageCode, courseId });
  return repository.getReviewSchedule({ userId: user.id, languageCode, courseId, limit: 50 });
}

// Thêm thẻ từ một chủ đề, giữ nguyên lịch thẻ đã có.
export async function addCardsFromTopic({ user, input, pool } = {}) {
  const { topicId } = input.params;
  const { courseId = null } = input.body ?? {};
  const repository = createRepository(pool);
  const topic = await repository.getTopic({ topicId });
  if (!topic) throw new AppError(404, 'TOPIC_NOT_FOUND', 'Topic was not found.');
  await requireAccess(repository, { userId: user.id, languageCode: topic.languageCode, courseId });
  return repository.addCardsFromTopic({ userId: user.id, topicId });
}
