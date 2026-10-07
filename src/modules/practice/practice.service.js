import { createHash } from 'node:crypto';
import { AppError } from '../../shared/errors/app-error.js';
import { withTransaction } from '../../database/transaction.js';
import { isFeatureEnabled } from '../features/feature-catalog.js';
import { createRepository as createExerciseRepository } from '../exercises/exercises.repository.js';
import { createRepository } from './practice.repository.js';

// Đề và hướng dẫn tự luyện Writing/Speaking; ghi nhận đã luyện, không tự tạo điểm.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê đề tự luyện Writing đã phát hành.
export async function listWritingPrompts({ user, input } = {}) {
  const { courseId, cursor, limit = 20 } = input.query;
  if (cursor && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Cursor must be a valid UUID.');
  }
  const { course, prompts } = await createRepository().listWritingPrompts({ courseId, userId: user.id, cursor, limit: limit + 1 });
  if (!course) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
  if (course.userStatus !== 'active' || !course.enrolled) throw new AppError(403, 'ENROLLMENT_REQUIRED', 'Enroll in this course before practicing.');
  if (!isFeatureEnabled('writing', course.capabilities, course.featureFlags)) throw new AppError(403, 'FEATURE_DISABLED', 'Writing is disabled for this course or language.');
  const items = prompts.slice(0, limit);
  return { items, nextCursor: prompts.length > limit ? items.at(-1).id : null };
}

// Liệt kê đề tự luyện Speaking đã phát hành.
export async function listSpeakingPrompts({ user, input } = {}) {
  const { courseId, cursor, limit = 20 } = input.query;
  if (cursor && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Cursor must be a valid UUID.');
  }
  const { course, prompts } = await createRepository().listSpeakingPrompts({ courseId, userId: user.id, cursor, limit: limit + 1 });
  if (!course) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
  if (course.userStatus !== 'active' || !course.enrolled) throw new AppError(403, 'ENROLLMENT_REQUIRED', 'Enroll in this course before practicing.');
  if (!isFeatureEnabled('speaking', course.capabilities, course.featureFlags)) throw new AppError(403, 'FEATURE_DISABLED', 'Speaking is disabled for this course or language.');
  const items = prompts.slice(0, limit);
  return { items, nextCursor: prompts.length > limit ? items.at(-1).id : null };
}

// Tạo hoặc khôi phục phiên luyện bài học trên mobile.
export async function startPracticeSession({ user, input } = {}) {
  const lessonId = input.body.lessonId.toLowerCase();
  const { contentVersion, clientRequestId } = input.body;
  const scope = 'practice.start';
  // Request ID trong API là chuỗi; chuyển ổn định sang UUID để lưu database.
  const hex = createHash('sha256').update(`${scope}:${clientRequestId}`).digest('hex');
  const requestId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const payloadHash = createHash('sha256').update(JSON.stringify({ lessonId, contentVersion })).digest('hex');
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      const exercisesRepository = createExerciseRepository(client);
      const session = await repository.getPracticeSession({ userId: user.id, lessonId, lock: true });
      const lesson = await exercisesRepository.getLessonAccess({ lessonId, userId: user.id });
      if (!lesson || lesson.status !== 'published' || lesson.courseStatus !== 'published' || !lesson.languageEnabled
        || !['en', 'zh'].includes(lesson.languageCode) || lesson.purpose === 'assessment_bank') {
        throw new AppError(404, 'LESSON_NOT_FOUND', 'Accessible published lesson was not found.');
      }
      if (lesson.userStatus !== 'active' || !lesson.enrolled) throw new AppError(403, 'ENROLLMENT_REQUIRED', 'Enroll in this course before practicing.');
      if (!lesson.prerequisitesCompleted) throw new AppError(403, 'LESSON_LOCKED', 'Complete the prerequisite lessons first.');
      const exercises = (await exercisesRepository.listLessonExercises({ lessonId }))
        .filter((exercise) => !['writing', 'speaking', 'handwriting'].includes(exercise.type));
      if (!exercises.length) throw new AppError(422, 'NO_PRACTICE_EXERCISES', 'This lesson has no objective exercises.');
      if (exercises.some((exercise) => !isFeatureEnabled(exercise.skill, lesson.capabilities, lesson.featureFlags))) {
        throw new AppError(403, 'FEATURE_DISABLED', 'An exercise skill is disabled for this course or language.');
      }
      const receipt = await exercisesRepository.claimRequest({ userId: user.id, scope, requestId, payloadHash });
      if (receipt.payloadHash !== payloadHash) throw new AppError(409, 'REQUEST_CONFLICT', 'Request ID was already used with a different payload.');
      if (receipt.response !== null) return receipt.response;
      if (contentVersion !== lesson.revision || (session && contentVersion !== session.contentVersion)) {
        throw new AppError(409, 'CONTENT_VERSION_CONFLICT', 'Content version does not match the lesson and session.');
      }
      const response = session ?? await repository.startPracticeSession({ userId: user.id, courseId: lesson.courseId,
        lessonId, contentVersion, requestId, payloadHash });
      await exercisesRepository.saveRequestResponse({ userId: user.id, scope, requestId, response });
      return response;
    });
  } catch (error) {
    if (error.code === '23505') throw new AppError(409, 'SESSION_CONFLICT', 'Session or request was already created.');
    throw error;
  }
}

// Lấy phiên và đáp án đã nộp của người dùng.
export async function getPracticeSession({ user, input } = {}) {
  const session = await createRepository().getPracticeSession({ sessionId: input.params.sessionId, userId: user.id });
  if (!session) throw new AppError(404, 'SESSION_NOT_FOUND', 'Practice session was not found.');
  const repository = createExerciseRepository();
  const lesson = await repository.getLessonAccess({ lessonId: session.lessonId, userId: user.id });
  if (!lesson || lesson.status !== 'published' || lesson.courseStatus !== 'published' || !lesson.languageEnabled
    || !['en', 'zh'].includes(lesson.languageCode) || lesson.purpose === 'assessment_bank') {
    throw new AppError(404, 'LESSON_NOT_FOUND', 'Accessible published lesson was not found.');
  }
  if (lesson.userStatus !== 'active' || !lesson.enrolled) throw new AppError(403, 'ENROLLMENT_REQUIRED', 'Enroll in this course before practicing.');
  if (!lesson.prerequisitesCompleted) throw new AppError(403, 'LESSON_LOCKED', 'Complete the prerequisite lessons first.');
  const exercises = await repository.listLessonExercises({ lessonId: lesson.id });
  if (exercises.some((exercise) => session.exerciseIds.includes(exercise.id)
    && !isFeatureEnabled(exercise.skill, lesson.capabilities, lesson.featureFlags))) {
    throw new AppError(403, 'FEATURE_DISABLED', 'An exercise skill is disabled for this course or language.');
  }
  return session;
}

// Hủy phiên đang luyện theo quyền sở hữu.
export async function abandonPracticeSession({ user, input } = {}) {
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const session = await repository.getPracticeSession({ sessionId: input.params.sessionId, userId: user.id, lock: true });
    if (!session) throw new AppError(404, 'SESSION_NOT_FOUND', 'Practice session was not found.');
    const exercisesRepository = createExerciseRepository(client);
    const lesson = await exercisesRepository.getLessonAccess({ lessonId: session.lessonId, userId: user.id, lock: true });
    if (!lesson || lesson.status !== 'published' || lesson.courseStatus !== 'published' || !lesson.languageEnabled
      || !['en', 'zh'].includes(lesson.languageCode) || lesson.purpose === 'assessment_bank') {
      throw new AppError(404, 'LESSON_NOT_FOUND', 'Accessible published lesson was not found.');
    }
    if (lesson.userStatus !== 'active' || !lesson.enrolled) throw new AppError(403, 'ENROLLMENT_REQUIRED', 'Enroll in this course before practicing.');
    if (!lesson.prerequisitesCompleted) throw new AppError(403, 'LESSON_LOCKED', 'Complete the prerequisite lessons first.');
    const exercises = await exercisesRepository.listLessonExercises({ lessonId: lesson.id });
    if (exercises.some((exercise) => session.exerciseIds.includes(exercise.id)
      && !isFeatureEnabled(exercise.skill, lesson.capabilities, lesson.featureFlags))) {
      throw new AppError(403, 'FEATURE_DISABLED', 'An exercise skill is disabled for this course or language.');
    }
    if (session.status === 'completed') throw new AppError(409, 'SESSION_CLOSED', 'Completed sessions cannot be abandoned.');
    if (session.status === 'abandoned') return session;
    return repository.abandonPracticeSession({ sessionId: session.id, userId: user.id });
  });
}

// Ghi nhận đã tự luyện, không tạo điểm chấm giả.
export async function recordSelfPractice({ user, input } = {}) {
  const promptId = input.body.promptId.toLowerCase();
  const { skill, durationSeconds, clientRequestId } = input.body;
  const practicedAt = new Date(input.body.practicedAt).toISOString();
  const scope = 'practice.self';
  const hex = createHash('sha256').update(`${scope}:${clientRequestId}`).digest('hex');
  const requestId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const payloadHash = createHash('sha256').update(JSON.stringify({ promptId, skill, practicedAt, durationSeconds })).digest('hex');
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      const exercisesRepository = createExerciseRepository(client);
      const prompt = await exercisesRepository.getExercise({ exerciseId: promptId });
      if (!prompt || prompt.type !== skill || prompt.skill !== skill) throw new AppError(404, 'PROMPT_NOT_FOUND', 'Matching self-practice prompt was not found.');
      const lesson = await exercisesRepository.getLessonAccess({ lessonId: prompt.lessonId, userId: user.id, lock: true });
      if (!lesson || lesson.status !== 'published' || lesson.courseStatus !== 'published' || !lesson.languageEnabled
        || !['en', 'zh'].includes(lesson.languageCode) || lesson.purpose === 'assessment_bank') {
        throw new AppError(404, 'LESSON_NOT_FOUND', 'Accessible published lesson was not found.');
      }
      if (lesson.userStatus !== 'active' || !lesson.enrolled) throw new AppError(403, 'ENROLLMENT_REQUIRED', 'Enroll in this course before practicing.');
      if (!lesson.prerequisitesCompleted) throw new AppError(403, 'LESSON_LOCKED', 'Complete the prerequisite lessons first.');
      if (!isFeatureEnabled(skill, lesson.capabilities, lesson.featureFlags)) throw new AppError(403, 'FEATURE_DISABLED', 'This skill is disabled for this course or language.');
      const receipt = await exercisesRepository.claimRequest({ userId: user.id, scope, requestId, payloadHash });
      if (receipt.payloadHash !== payloadHash) throw new AppError(409, 'REQUEST_CONFLICT', 'Request ID was already used with a different payload.');
      if (receipt.response !== null) return receipt.response;
      if (Date.parse(practicedAt) > Date.now()) throw new AppError(422, 'VALIDATION_ERROR', 'Practice time cannot be in the future.');
      const response = await repository.recordSelfPractice({ userId: user.id, courseId: lesson.courseId,
        lessonId: lesson.id, promptId, skill, practicedAt, durationSeconds, requestId });
      await exercisesRepository.saveRequestResponse({ userId: user.id, scope, requestId, response });
      return response;
    });
  } catch (error) {
    if (error.code === '23505') throw new AppError(409, 'PRACTICE_CONFLICT', 'Self-practice or request was already recorded.');
    throw error;
  }
}
