import { createHash } from 'node:crypto';
import { AppError } from '../../shared/errors/app-error.js';
import { withTransaction } from '../../database/transaction.js';
import { isFeatureEnabled } from '../features/feature-catalog.js';
import { createRepository } from './exercises.repository.js';

// Nhận đáp án, chấm khách quan, lời giải; lưu attempt và tiến độ trong cùng transaction.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê bài tập của bài học, không trả khóa đáp án.
export async function listLessonExercises({ user, input } = {}) {
  const repository = createRepository();
  const lesson = await repository.getLessonAccess({ lessonId: input.params.lessonId, userId: user.id });
  requireLessonAccess(lesson);
  const exercises = await repository.listLessonExercises({ lessonId: lesson.id });
  exercises.forEach((exercise) => requireFeature(lesson, exercise.skill));
  return exercises.map((exercise) => exerciseResponse(exercise, lesson.explanationLocale));
}

// Lấy một bài tập được phép làm.
export async function getExercise({ user, input } = {}) {
  const repository = createRepository();
  const exercise = await repository.getExercise({ exerciseId: input.params.exerciseId });
  if (!exercise) throw new AppError(404, 'EXERCISE_NOT_FOUND', 'Exercise was not found.');
  const lesson = await repository.getLessonAccess({ lessonId: exercise.lessonId, userId: user.id });
  requireLessonAccess(lesson);
  requireFeature(lesson, exercise.skill);
  return exerciseResponse(exercise, lesson.explanationLocale);
}

// Chấm đáp án từng câu, lưu phiên và chống request trùng.
export async function submitAnswer({ user, input } = {}) {
  const exerciseId = input.params.exerciseId.toLowerCase();
  const { contentVersion, value, clientRequestId } = input.body;
  const sessionId = input.body.sessionId.toLowerCase();
  const retryOfAnswerId = input.body.retryOfAnswerId?.toLowerCase() ?? null;
  const scope = 'exercise.submit';
  const requestId = requestUuid(scope, clientRequestId);
  const payloadHash = createHash('sha256').update(JSON.stringify({ exerciseId, sessionId, contentVersion, value, retryOfAnswerId })).digest('hex');
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      const session = await repository.getPracticeSession({ sessionId, userId: user.id });
      if (!session) throw new AppError(404, 'SESSION_NOT_FOUND', 'Practice session was not found.');
      const lesson = await repository.getLessonAccess({ lessonId: session.lessonId, userId: user.id, lock: true });
      requireLessonAccess(lesson);
      if (!session.exerciseIds.includes(exerciseId)) throw new AppError(422, 'VALIDATION_ERROR', 'Exercise does not belong to this session.');
      const exercise = await repository.getExercise({ exerciseId, includeKey: true });
      if (!exercise || exercise.lessonId !== lesson.id) throw new AppError(404, 'EXERCISE_NOT_FOUND', 'Exercise was not found.');
      requireFeature(lesson, exercise.skill);
      const receipt = await repository.claimRequest({ userId: user.id, scope, requestId, payloadHash });
      if (receipt.payloadHash !== payloadHash) throw new AppError(409, 'REQUEST_CONFLICT', 'Request ID was already used with a different payload.');
      if (receipt.response !== null) return receipt.response;
      if (contentVersion !== lesson.revision || contentVersion !== session.contentVersion) {
        throw new AppError(409, 'CONTENT_VERSION_CONFLICT', 'Content version does not match the lesson and session.');
      }
      if (session.status === 'abandoned' || (session.status === 'completed' && !retryOfAnswerId)) {
        throw new AppError(409, 'SESSION_CLOSED', 'This session does not accept a new first answer.');
      }
      const history = await repository.getAnswerHistory({ sessionId, exerciseId });
      if (retryOfAnswerId) {
        if (!history.some((answer) => answer.id === retryOfAnswerId)) throw new AppError(404, 'ANSWER_NOT_FOUND', 'Previous answer was not found in this session.');
        if (history.some((answer) => answer.retryOfAnswerId === retryOfAnswerId)) throw new AppError(409, 'RETRY_CONFLICT', 'Previous answer already has a retry.');
      } else if (history.length) {
        throw new AppError(409, 'ANSWER_ALREADY_SUBMITTED', 'Use an explicit retry to answer this exercise again.');
      }
      const feedback = gradeAnswer(exercise, value);
      const response = await repository.submitAnswer({ userId: user.id, courseId: lesson.courseId, lessonId: lesson.id,
        exerciseId, sessionId, retryOfAnswerId, requestId, payloadHash, value, feedback, skill: exercise.skill });
      await repository.saveRequestResponse({ userId: user.id, scope, requestId, response });
      return response;
    });
  } catch (error) {
    if (error.code === '23505') throw new AppError(409, 'SUBMISSION_CONFLICT', 'Answer or request was already submitted.');
    throw error;
  }
}

// Chấm lượt nộp toàn bài và cập nhật activity trong transaction.
export async function submitLessonAttempt({ user, input } = {}) {
  const lessonId = input.params.lessonId.toLowerCase();
  const { contentVersion, clientRequestId } = input.body;
  const answers = input.body.answers.map((answer) => ({ exerciseId: answer.exerciseId.toLowerCase(), value: answer.value }))
    .sort((a, b) => a.exerciseId.localeCompare(b.exerciseId));
  const scope = 'lesson.submit';
  const requestId = requestUuid(scope, clientRequestId);
  const payloadHash = createHash('sha256').update(JSON.stringify({ lessonId, contentVersion, answers })).digest('hex');
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      const lesson = await repository.getLessonAccess({ lessonId, userId: user.id, lock: true });
      requireLessonAccess(lesson);
      const exercises = (await repository.listLessonExercises({ lessonId, includeKey: true }))
        .filter((exercise) => !['writing', 'speaking', 'handwriting'].includes(exercise.type));
      exercises.forEach((exercise) => requireFeature(lesson, exercise.skill));
      const receipt = await repository.claimRequest({ userId: user.id, scope, requestId, payloadHash });
      if (receipt.payloadHash !== payloadHash) throw new AppError(409, 'REQUEST_CONFLICT', 'Request ID was already used with a different payload.');
      if (receipt.response !== null) return receipt.response;
      if (contentVersion !== lesson.revision) throw new AppError(409, 'CONTENT_VERSION_CONFLICT', 'Content version does not match the lesson.');
      const byId = new Map(answers.map((answer) => [answer.exerciseId, answer.value]));
      if (!exercises.length || answers.length !== exercises.length || byId.size !== answers.length
        || exercises.some((exercise) => !byId.has(exercise.id))) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Submit every objective exercise exactly once.');
      }
      const correctItems = exercises.filter((exercise) => gradeAnswer(exercise, byId.get(exercise.id)).correct).length;
      const totalItems = exercises.length;
      const score = Math.round(correctItems / totalItems * 10000) / 100;
      const response = await repository.submitLessonAttempt({ userId: user.id, courseId: lesson.courseId, lessonId,
        contentVersion, requestId, payloadHash, answers, correctItems, totalItems, score });
      await repository.saveRequestResponse({ userId: user.id, scope, requestId, response });
      return response;
    });
  } catch (error) {
    if (error.code === '23505') throw new AppError(409, 'SUBMISSION_CONFLICT', 'Attempt or request was already submitted.');
    throw error;
  }
}

// Lấy kết quả lượt làm bài thuộc người dùng.
export async function getAttempt({ user, input } = {}) {
  const repository = createRepository();
  const attempt = await repository.getAttempt({ attemptId: input.params.attemptId, userId: user.id });
  if (!attempt) throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Your lesson attempt was not found.');
  const lesson = await repository.getLessonAccess({ lessonId: attempt.lessonId, userId: user.id });
  requireLessonAccess(lesson);
  const exercises = await repository.listLessonExercises({ lessonId: attempt.lessonId });
  exercises.filter((exercise) => !['writing', 'speaking', 'handwriting'].includes(exercise.type))
    .forEach((exercise) => requireFeature(lesson, exercise.skill));
  return attempt;
}

// Private helpers keep the same access and grading rules in all five operations.
function requireLessonAccess(lesson) {
  if (!lesson || lesson.status !== 'published' || lesson.courseStatus !== 'published' || !lesson.languageEnabled
    || !['en', 'zh'].includes(lesson.languageCode) || lesson.purpose === 'assessment_bank') {
    throw new AppError(404, 'LESSON_NOT_FOUND', 'Accessible published lesson was not found.');
  }
  if (lesson.userStatus !== 'active' || !lesson.enrolled) throw new AppError(403, 'ENROLLMENT_REQUIRED', 'Enroll in this course before accessing exercises.');
  if (!lesson.prerequisitesCompleted) throw new AppError(403, 'LESSON_LOCKED', 'Complete the prerequisite lessons first.');
}

function requireFeature(lesson, skill) {
  if (!isFeatureEnabled(skill, lesson.capabilities, lesson.featureFlags)) throw new AppError(403, 'FEATURE_DISABLED', 'Exercise skill is disabled for this course or language.');
}

function exerciseResponse(exercise, locale) {
  const response = { id: exercise.id, lessonId: exercise.lessonId,
    type: ['ordering', 'multiple_choice'].includes(exercise.type) ? exercise.type : 'other', skill: exercise.skill, prompt: exercise.prompt,
    options: exercise.options.map(({ id, text, pinyin }) => ({ id, text, ...(typeof pinyin === 'string' ? { pinyin } : {}) })) };
  const guidance = exercise.guidance[locale] ?? exercise.guidance.vi ?? exercise.guidance.en ?? exercise.guidance.zh;
  if (typeof guidance === 'string' && guidance.length) response.guidance = guidance;
  return response;
}

function gradeAnswer(exercise, value) {
  if (!['multiple_choice', 'ordering'].includes(exercise.type)) throw new AppError(422, 'EXERCISE_TYPE_NOT_SUPPORTED', 'This exercise requires a different grading flow.');
  const ids = exercise.options.map((option) => option.id);
  const grading = exercise.grading;
  if (!grading || !ids.length || ids.some((id) => typeof id !== 'string' || !id.length) || new Set(ids).size !== ids.length) {
    throw new AppError(500, 'INVALID_EXERCISE_CONTENT', 'Exercise options or answer key are invalid.');
  }
  let correct, completedSentence = typeof grading.correctSentence === 'string' ? grading.correctSentence : null;
  if (exercise.type === 'multiple_choice') {
    if (typeof grading.answer !== 'string' || !ids.includes(grading.answer)) throw new AppError(500, 'INVALID_EXERCISE_CONTENT', 'Exercise answer key is invalid.');
    if (typeof value !== 'string' || !ids.includes(value)) throw new AppError(422, 'VALIDATION_ERROR', 'Answer must be one of the option IDs.');
    correct = value === grading.answer;
  } else {
    const sequences = grading.acceptedSequences;
    if (!Array.isArray(sequences) || !sequences.length || sequences.some((sequence) => !Array.isArray(sequence)
      || sequence.length !== ids.length || new Set(sequence).size !== ids.length || sequence.some((id) => !ids.includes(id)))) {
      throw new AppError(500, 'INVALID_EXERCISE_CONTENT', 'Exercise answer sequences are invalid.');
    }
    if (!Array.isArray(value) || value.length !== ids.length || new Set(value).size !== ids.length || value.some((id) => !ids.includes(id))) {
      throw new AppError(422, 'VALIDATION_ERROR', 'Use each token ID exactly once.');
    }
    correct = sequences.some((sequence) => sequence.every((id, index) => value[index] === id));
    completedSentence ??= sequences[0].map((id) => exercise.options.find((option) => option.id === id).text)
      .join(exercise.languageCode === 'zh' ? '' : ' ');
  }
  return { correct, completedSentence, explanation: exercise.explanation ?? null };
}

function requestUuid(scope, clientRequestId) {
  // Contracts accept readable request IDs; PostgreSQL stores UUIDs. Map every ID deterministically.
  const hex = createHash('sha256').update(`exercises:${scope}:${clientRequestId}`).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
