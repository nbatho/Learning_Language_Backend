import { notImplemented } from '../../shared/errors/app-error.js';

// Phiên ghép từ/trắc nghiệm nhanh; server kiểm soát thời gian, đáp án và điểm.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Tạo phiên trò chơi với câu hỏi và hạn giờ server.
export async function startSession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./games.repository.js');
  const { withTransaction } = await import('../../database/transaction.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { createHash, randomUUID, randomInt } = await import('node:crypto');
  if (!user?.id) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  const { courseId, mode, clientRequestId } = input.body;
  // The HTTP contract accepts opaque request IDs; the database stores UUIDs.
  const hash = createHash('sha256').update(clientRequestId).digest('hex').slice(0, 32);
  const requestId = hash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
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
    if (!access?.available) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
    if (!access.enrolled) throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to play.');
    if (!access.gamesEnabled) throw new AppError(403, 'FEATURE_DISABLED', 'Games are not enabled.');
    const prepared = await repository.startSession({ userId: user.id, courseId, requestId });
    if (prepared.existing) {
      const previous = prepared.existing;
      if (previous.courseId !== courseId || previous.mode !== (mode === 'quiz' ? 'quick_quiz' : mode)) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This clientRequestId was used for a different game.');
      }
      return previous.id;
    }
    const words = prepared.words;
    if (words.length < 2) {
      throw new AppError(409, 'GAME_CONTENT_UNAVAILABLE', 'At least two distinct course words in a published topic are required.');
    }
    // Current game rules: up to ten words, fifteen seconds per word, equal weight.
    // Matching shares a shuffled bank; quiz offers up to four shuffled choices.
    const bank = shuffle(words.map((word) => ({ id: randomUUID(), text: word.gloss, lexemeId: word.id })));
    const questions = shuffle(words).map((word) => {
      const correct = bank.find((option) => option.lexemeId === word.id);
      const options = mode === 'matching' ? bank : shuffle([
        correct, ...shuffle(bank.filter((option) => option.id !== correct.id)).slice(0, 3),
      ]);
      return { id: randomUUID(), prompt: word.text, correctId: correct.id,
        options: options.map(({ id, text }) => ({ id, text })) };
    });
    return repository.startSession({ userId: user.id, courseId, requestId, mode,
      topicId: words[0].topicId, languageCode: access.languageCode, questions,
      durationSeconds: questions.length * 15 });
  });
  return getSession({ user, input: { params: { sessionId } } });
}

// Lấy phiên, không lộ key hoặc snapshot nội bộ.
export async function getSession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./games.repository.js');
  const { withTransaction } = await import('../../database/transaction.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  if (!user?.id) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const params = { userId: user.id, sessionId: input.params.sessionId };
    const session = await repository.getSession(params);
    if (!session) throw new AppError(404, 'GAME_SESSION_NOT_FOUND', 'Game session was not found.');
    if (!session.available) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
    if (!session.enrolled) throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to play.');
    if (!session.gamesEnabled) throw new AppError(403, 'FEATURE_DISABLED', 'Games are not enabled.');
    // Expiry is persisted, including when a player only reloads the session.
    const finished = await repository.finishSession({ ...params, expireOnly: true });
    if (finished) Object.assign(session, finished);
    const score = session.score ?? Math.round(100 * session.answers.filter((answer) => answer.correct).length / session.questions.length);
    return { id: session.id, mode: session.mode === 'quick_quiz' ? 'quiz' : session.mode,
      status: session.status, expiresAt: session.expiresAt, score,
      questions: session.questions.map(({ id, prompt, options }) => ({ id, prompt,
        options: options.map(({ id: optionId, text }) => ({ id: optionId, text })) })) };
  });
}

// Nhận đáp án đầu tiên trong hạn và tính điểm server.
export async function submitAnswer({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./games.repository.js');
  const { withTransaction } = await import('../../database/transaction.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { createHash } = await import('node:crypto');
  if (!user?.id) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  const { sessionId } = input.params;
  const { questionId, selectedId, clientRequestId } = input.body;
  const hash = createHash('sha256').update(clientRequestId).digest('hex').slice(0, 32);
  const requestId = hash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const payloadHash = createHash('sha256').update(JSON.stringify({ sessionId, questionId, selectedId })).digest('hex');
  const outcome = await withTransaction(async (client) => {
    const repository = createRepository(client);
    const params = { userId: user.id, sessionId, requestId };
    const session = await repository.getSession(params);
    if (!session) throw new AppError(404, 'GAME_SESSION_NOT_FOUND', 'Game session was not found.');
    if (!session.available) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
    if (!session.enrolled) throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to play.');
    if (!session.gamesEnabled) throw new AppError(403, 'FEATURE_DISABLED', 'Games are not enabled.');
    if (session.previousRequest) {
      if (session.previousRequest.payloadHash !== payloadHash) {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This clientRequestId was used for a different answer.');
      }
      return { result: session.previousRequest.response };
    }
    const expired = await repository.finishSession({ ...params, expireOnly: true });
    // Return the error after commit so the expiry update is retained.
    if (expired || session.status === 'expired') return { closed: 'expired' };
    if (session.status !== 'in_progress') return { closed: 'completed' };
    const question = session.questions.find((item) => item.id === questionId);
    if (!question) throw new AppError(422, 'GAME_QUESTION_NOT_FOUND', 'Question does not belong to this game.');
    if (!question.options.some((option) => option.id === selectedId)) {
      throw new AppError(422, 'INVALID_GAME_OPTION', 'Option does not belong to this question.');
    }
    if (session.answers.some((answer) => answer.questionId === questionId)) {
      throw new AppError(409, 'GAME_QUESTION_ALREADY_ANSWERED', 'Only the first answer is accepted.');
    }
    const correct = question.correctId === selectedId;
    const result = { questionId, correct,
      score: Math.round(100 * (session.answers.filter((answer) => answer.correct).length + Number(correct)) / session.questions.length),
      remainingQuestions: session.questions.length - session.answers.length - 1 };
    const accepted = await repository.submitAnswer({ ...params, payloadHash, questionId, selectedId, correct, result });
    if (!accepted) {
      await repository.finishSession({ ...params, expireOnly: true });
      return { closed: 'expired' };
    }
    return { result };
  });
  if (outcome.closed) {
    throw new AppError(409, outcome.closed === 'expired' ? 'GAME_SESSION_EXPIRED' : 'GAME_SESSION_FINISHED', 'This game no longer accepts answers.');
  }
  return outcome.result;
}

// Chốt phiên và trả kết quả được phép hiển thị.
export async function finishSession({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./games.repository.js');
  const { withTransaction } = await import('../../database/transaction.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  if (!user?.id) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
  const { sessionId } = input.params;
  await withTransaction(async (client) => {
    const repository = createRepository(client);
    const params = { userId: user.id, sessionId };
    const session = await repository.getSession(params);
    if (!session) throw new AppError(404, 'GAME_SESSION_NOT_FOUND', 'Game session was not found.');
    if (!session.available) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
    if (!session.enrolled) throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to play.');
    if (!session.gamesEnabled) throw new AppError(403, 'FEATURE_DISABLED', 'Games are not enabled.');
    await repository.finishSession(params);
  });
  return getSession({ user, input: { params: { sessionId } } });
}
