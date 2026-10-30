import { createHash, randomInt, randomUUID } from 'node:crypto';
import { createRepository } from './games.repository.js';
import { withTransaction } from '../../database/transaction.js';
import { createRequestLog, hashPayload } from '../../shared/idempotency.js';
import { conflict, forbidden, notFound, unauthorized, validationError } from '../../shared/errors/app-error.js';
// Phiên ghép từ/trắc nghiệm nhanh; server kiểm soát thời gian, đáp án và điểm.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Tạo phiên trò chơi với câu hỏi và hạn giờ server.
export async function startSession({ user, input } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  const { courseId, mode, clientRequestId } = input.body;
  // The HTTP contract accepts opaque request IDs; the database stores UUIDs.
  const requestId = requestUuid(clientRequestId);
  const shuffle = (items) => {
    const result = [...items];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const j = randomInt(i + 1);
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  };
  const sessionId = await withTransaction(async (client) => {
    const repository = createRepository(client);
    const access = await repository.getSession({ userId: user.id, courseId });
    if (!access?.available) throw notFound('Published course was not found.');
    if (!access.enrolled) throw forbidden('Enroll in this course to play.');
    if (!access.gamesEnabled) throw forbidden('Games are not enabled.');
    // Close this player's abandoned games before opening another one.
    await repository.expireSessions({ userId: user.id });
    const prepared = await repository.startSession({ userId: user.id, courseId, requestId });
    if (prepared.existing) {
      const previous = prepared.existing;
      // PostgreSQL returns lower-case UUIDs; the contract also accepts upper-case input.
      if (previous.courseId !== courseId.toLowerCase() || previous.mode !== (mode === 'quiz' ? 'quick_quiz' : mode)) {
        throw conflict('This clientRequestId was used for a different game.');
      }
      return previous.id;
    }
    const words = prepared.words;
    if (words.length < 2) {
      throw conflict('At least two distinct course words in a published topic are required.');
    }
    // Current game rules: up to ten words, fifteen seconds per word, equal weight.
    // Matching shares a shuffled bank; quiz offers up to four shuffled choices.
    const bank = shuffle(words.map((word) => ({ id: randomUUID(), text: word.gloss, lexemeId: word.id })));
    const questions = shuffle(words).map((word) => {
      const correct = bank.find((option) => option.lexemeId === word.id);
      const options =
        mode === 'matching'
          ? bank
          : shuffle([correct, ...shuffle(bank.filter((option) => option.id !== correct.id)).slice(0, 3)]);
      return {
        id: randomUUID(),
        prompt: word.text,
        correctId: correct.id,
        options: options.map(({ id, text }) => ({ id, text })),
      };
    });
    return repository.startSession({
      userId: user.id,
      courseId,
      requestId,
      mode,
      topicId: words[0].topicId,
      languageCode: access.languageCode,
      questions,
      durationSeconds: questions.length * 15,
    });
  });
  return getSession({ user, input: { params: { sessionId } } });
}

// Lấy phiên kèm đáp án đã nhận từng câu; đáp án đúng chỉ trả khi phiên đã kết thúc.
// Phiên đã kết thúc vẫn xem lại được khi trò chơi bị tắt; chỉ phiên đang chơi cần quyền chơi.
export async function getSession({ user, input } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const params = { userId: user.id, sessionId: input.params.sessionId };
    const session = await repository.getSession(params);
    if (!session) throw notFound('Game session was not found.');
    if (!session.available) throw notFound('Published course was not found.');
    // Expiry is persisted, including when a player only reloads the session.
    const finished = await repository.finishSession({ ...params, expireOnly: true });
    if (finished) Object.assign(session, finished);
    if (session.status === 'in_progress') {
      if (!session.enrolled) throw forbidden('Enroll in this course to play.');
      if (!session.gamesEnabled) throw forbidden('Games are not enabled.');
    }
    const score =
      session.score ??
      Math.round((100 * session.answers.filter((answer) => answer.correct).length) / session.questions.length);
    const closed = session.status !== 'in_progress';
    return {
      id: session.id,
      mode: session.mode === 'quick_quiz' ? 'quiz' : session.mode,
      status: session.status,
      expiresAt: session.expiresAt,
      score,
      questions: session.questions.map(({ id, prompt, options, correctId }) => {
        const answer = session.answers.find((item) => item.questionId === id);
        return {
          id,
          prompt,
          options: options.map(({ id: optionId, text }) => ({ id: optionId, text })),
          answer: answer ? { selectedId: answer.selectedId, correct: answer.correct } : null,
          ...(closed ? { correctId } : {}),
        };
      }),
    };
  });
}

// Chốt hàng loạt phiên quá hạn bị bỏ dở (job src/jobs/games-expiry.js); trả số phiên đã chốt.
export async function expireOverdueSessions({ limit = 500, pool } = {}) {
  return withTransaction((client) => createRepository(client).expireSessions({ limit }), pool);
}

// Nhận đáp án đầu tiên trong hạn và tính điểm server.
export async function submitAnswer({ user, input } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  const { sessionId } = input.params;
  const { questionId, selectedId, clientRequestId } = input.body;
  const requestId = requestUuid(clientRequestId);
  const payloadHash = hashPayload({ sessionId, questionId, selectedId });
  const outcome = await withTransaction(async (client) => {
    const repository = createRepository(client);
    const params = { userId: user.id, sessionId, requestId };
    const session = await repository.getSession(params);
    if (!session) throw notFound('Game session was not found.');
    if (!session.available) throw notFound('Published course was not found.');
    if (!session.enrolled) throw forbidden('Enroll in this course to play.');
    if (!session.gamesEnabled) throw forbidden('Games are not enabled.');
    const requests = createRequestLog(client);
    const previous = await requests.claim({
      userId: user.id,
      scope: 'games.answer',
      requestId,
      payloadHash,
      onConflict: () => conflict('This clientRequestId was used for a different answer.'),
    });
    if (previous !== null) return { result: previous };
    const expired = await repository.finishSession({ ...params, expireOnly: true });
    // Return the error after commit so the expiry update is retained.
    if (expired || session.status === 'expired') return { closed: 'expired' };
    if (session.status !== 'in_progress') return { closed: 'completed' };
    const question = session.questions.find((item) => item.id === questionId);
    if (!question) throw validationError('Question does not belong to this game.');
    if (!question.options.some((option) => option.id === selectedId)) {
      throw validationError('Option does not belong to this question.');
    }
    if (session.answers.some((answer) => answer.questionId === questionId)) {
      throw conflict('Only the first answer is accepted.');
    }
    const correct = question.correctId === selectedId;
    const result = {
      questionId,
      correct,
      score: Math.round(
        (100 * (session.answers.filter((answer) => answer.correct).length + Number(correct))) /
          session.questions.length,
      ),
      remainingQuestions: session.questions.length - session.answers.length - 1,
    };
    const accepted = await repository.submitAnswer({ ...params, questionId, selectedId, correct, result });
    if (!accepted) {
      await repository.finishSession({ ...params, expireOnly: true });
      return { closed: 'expired' };
    }
    await requests.save({ userId: user.id, scope: 'games.answer', requestId, response: result });
    return { result };
  });
  if (outcome.closed) {
    throw conflict('This game no longer accepts answers.');
  }
  return outcome.result;
}

// Chốt phiên và trả kết quả được phép hiển thị.
export async function finishSession({ user, input } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  const { sessionId } = input.params;
  await withTransaction(async (client) => {
    const repository = createRepository(client);
    const params = { userId: user.id, sessionId };
    const session = await repository.getSession(params);
    if (!session) throw notFound('Game session was not found.');
    if (!session.available) throw notFound('Published course was not found.');
    if (!session.enrolled) throw forbidden('Enroll in this course to play.');
    if (!session.gamesEnabled) throw forbidden('Games are not enabled.');
    await repository.finishSession(params);
  });
  return getSession({ user, input: { params: { sessionId } } });
}

// Keep the original game UUID mapping so requests stored before this refactor still replay.
function requestUuid(clientRequestId) {
  const hash = createHash('sha256').update(clientRequestId).digest('hex').slice(0, 32);
  return hash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
