import { conflict, forbidden, notFound, validationError } from '../../shared/errors/app-error.js';
import { withTransaction } from '../../database/transaction.js';
import { createRequestLog, hashPayload, requestUuid } from '../../shared/idempotency.js';
import { isFeatureEnabled } from '../features/feature-catalog.js';
import { getAccessibleLesson, listExercises, findExercise } from '../exercises/exercises.service.js';
import * as repository from './practice.repository.js';

// Đề và hướng dẫn tự luyện Writing/Speaking; ghi nhận đã luyện, không tự tạo điểm.
// Quyền vào bài học dùng chung luật với module exercises.

const ACTION = 'practicing';

// Liệt kê đề tự luyện Writing đã phát hành.
export async function listWritingPrompts({ user, input }) {
  return listPrompts({ user, input }, 'writing');
}

// Liệt kê đề tự luyện Speaking đã phát hành.
export async function listSpeakingPrompts({ user, input }) {
  return listPrompts({ user, input }, 'speaking');
}

// Tạo hoặc khôi phục phiên luyện bài học trên mobile.
export async function startPracticeSession({ user, input }) {
  const lessonId = input.body.lessonId.toLowerCase();
  const { contentVersion, clientRequestId } = input.body;
  const scope = 'practice.start';
  const requestId = practiceRequestId(scope, clientRequestId);
  const payloadHash = hashPayload({ lessonId, contentVersion });
  try {
    return await withTransaction(async (client) => {
      const session = await repository.getPracticeSession({ userId: user.id, lessonId, lock: true }, client);
      const lesson = await getAccessibleLesson({ db: client, lessonId, userId: user.id, action: ACTION });
      const exercises = objectiveOnly(await listExercises({ db: client, lessonId }));
      if (!exercises.length) throw validationError('This lesson has no objective exercises.');
      requireSkills(lesson, exercises);
      const requests = createRequestLog(client);
      const previous = await requests.claim({ userId: user.id, scope, requestId, payloadHash });
      if (previous !== null) return previous;
      if (contentVersion !== lesson.revision || (session && contentVersion !== session.contentVersion)) {
        throw conflict('Content version does not match the lesson and session.');
      }
      const response =
        session ??
        (await repository.startPracticeSession(
          { userId: user.id, courseId: lesson.courseId, lessonId, contentVersion, requestId, payloadHash },
          client,
        ));
      await requests.save({ userId: user.id, scope, requestId, response });
      return response;
    });
  } catch (error) {
    if (error.code === '23505') throw conflict('Session or request was already created.');
    throw error;
  }
}

// Lấy phiên và đáp án đã nộp của người dùng.
export async function getPracticeSession({ user, input }) {
  const session = await repository.getPracticeSession({ sessionId: input.params.sessionId, userId: user.id });
  if (!session) throw notFound('Practice session was not found.');
  await requireSessionLesson({ user, session });
  return session;
}

// Hủy phiên đang luyện theo quyền sở hữu.
export async function abandonPracticeSession({ user, input }) {
  return withTransaction(async (client) => {
    const session = await repository.getPracticeSession(
      { sessionId: input.params.sessionId, userId: user.id, lock: true },
      client,
    );
    if (!session) throw notFound('Practice session was not found.');
    await requireSessionLesson({ user, session, db: client, lock: true });
    if (session.status === 'completed') throw conflict('Completed sessions cannot be abandoned.');
    if (session.status === 'abandoned') return session;
    return repository.abandonPracticeSession({ sessionId: session.id, userId: user.id }, client);
  });
}

// Ghi nhận đã tự luyện, không tạo điểm chấm giả.
export async function recordSelfPractice({ user, input }) {
  const promptId = input.body.promptId.toLowerCase();
  const { skill, durationSeconds, clientRequestId } = input.body;
  const practicedAt = new Date(input.body.practicedAt).toISOString();
  const scope = 'practice.self';
  const requestId = practiceRequestId(scope, clientRequestId);
  const payloadHash = hashPayload({ promptId, skill, practicedAt, durationSeconds });
  try {
    return await withTransaction(async (client) => {
      const prompt = await findExercise({ db: client, exerciseId: promptId });
      if (!prompt || prompt.type !== skill || prompt.skill !== skill)
        throw notFound('Matching self-practice prompt was not found.');
      const lesson = await getAccessibleLesson({
        db: client,
        lessonId: prompt.lessonId,
        userId: user.id,
        lock: true,
        action: ACTION,
      });
      if (!isFeatureEnabled(skill, lesson.capabilities, lesson.featureFlags))
        throw forbidden('This skill is disabled for this course or language.');
      const requests = createRequestLog(client);
      const previous = await requests.claim({ userId: user.id, scope, requestId, payloadHash });
      if (previous !== null) return previous;
      if (Date.parse(practicedAt) > Date.now()) throw validationError('Practice time cannot be in the future.');
      const response = await repository.recordSelfPractice(
        {
          userId: user.id,
          courseId: lesson.courseId,
          lessonId: lesson.id,
          promptId,
          skill,
          practicedAt,
          durationSeconds,
          requestId,
        },
        client,
      );
      await requests.save({ userId: user.id, scope, requestId, response });
      return response;
    });
  } catch (error) {
    if (error.code === '23505') throw conflict('Self-practice or request was already recorded.');
    throw error;
  }
}

async function listPrompts({ user, input }, skill) {
  const { courseId, cursor, limit = 20 } = input.query;
  if (cursor && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
    throw validationError('Cursor must be a valid UUID.');
  }
  const load = skill === 'writing' ? 'listWritingPrompts' : 'listSpeakingPrompts';
  const { course, prompts } = await repository[load]({ courseId, userId: user.id, cursor, limit: limit + 1 });
  if (!course) throw notFound('Published course was not found.');
  if (course.userStatus !== 'active' || !course.enrolled) throw forbidden('Enroll in this course before practicing.');
  if (!isFeatureEnabled(skill, course.capabilities, course.featureFlags)) {
    const label = skill === 'writing' ? 'Writing' : 'Speaking';
    throw forbidden(`${label} is disabled for this course or language.`);
  }
  const items = prompts.slice(0, limit);
  return { items, nextCursor: prompts.length > limit ? items.at(-1).id : null };
}

// The lesson of an existing session must still be accessible, with every session skill enabled.
async function requireSessionLesson({ user, session, db, lock = false }) {
  const lesson = await getAccessibleLesson({ db, lessonId: session.lessonId, userId: user.id, lock, action: ACTION });
  const exercises = await listExercises({ db, lessonId: lesson.id });
  requireSkills(
    lesson,
    exercises.filter((exercise) => session.exerciseIds.includes(exercise.id)),
  );
}

function requireSkills(lesson, exercises) {
  if (exercises.some((exercise) => !isFeatureEnabled(exercise.skill, lesson.capabilities, lesson.featureFlags))) {
    throw forbidden('An exercise skill is disabled for this course or language.');
  }
}

const objectiveOnly = (exercises) =>
  exercises.filter((exercise) => !['writing', 'speaking', 'handwriting'].includes(exercise.type));

// Practice request IDs use the fixed variant digit `a`; keep it so stored receipts still match.
const practiceRequestId = (scope, clientRequestId) => requestUuid(`${scope}:${clientRequestId}`, 'a');
