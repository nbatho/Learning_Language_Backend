import { conflict, forbidden, notFound, notImplemented } from '../../shared/errors/app-error.js';
import { withTransaction } from '../../database/transaction.js';
import { createRequestLog, hashPayload, requestUuid } from '../../shared/idempotency.js';
import { toPage, uuidCursor } from '../../shared/pagination.js';
import { FEATURE_CODES, isFeatureEnabled } from '../features/feature-catalog.js';
import { getAccessibleLesson } from '../exercises/exercises.service.js';
import * as repository from './pronunciation.repository.js';

const ACTION = 'practicing pronunciation';

export async function listTasks({ user, input } = {}) {
  const { lessonId, limit = 20, cursor } = input.query;
  const lesson = await getAccessibleLesson({ lessonId, userId: user.id, action: ACTION });
  requirePronunciation(lesson);
  const skills = FEATURE_CODES.filter((code) => isFeatureEnabled(code, lesson.capabilities, lesson.featureFlags));
  const rows = await repository.listTasks({
    lessonId: lesson.id,
    skills,
    cursor: uuidCursor(cursor),
    limit: limit + 1,
  });
  return toPage(rows.map(toTask), limit);
}

export async function getTask({ user, input } = {}) {
  const task = await repository.getTask({ taskId: input.params.taskId });
  if (!task) throw notFound('Pronunciation task was not found.');
  const lesson = await getAccessibleLesson({ lessonId: task.lessonId, userId: user.id, action: ACTION });
  requirePronunciation(lesson, task.skill);
  return toTask(task);
}

export async function createAttempt({ user, input } = {}) {
  const taskId = input.body.taskId.toLowerCase();
  const mediaId = input.body.mediaId.toLowerCase();
  const scope = 'pronunciation.attempt';
  const requestId = requestUuid(`pronunciation:${scope}:${input.body.clientRequestId}`);
  const payloadHash = hashPayload({ taskId, mediaId });
  try {
    return await withTransaction(async (client) => {
      const task = await repository.getTask({ taskId }, client);
      if (!task) throw notFound('Pronunciation task was not found.');
      const lesson = await getAccessibleLesson({
        db: client,
        lessonId: task.lessonId,
        userId: user.id,
        lock: true,
        action: ACTION,
      });
      requirePronunciation(lesson, task.skill);
      const requests = createRequestLog(client);
      const previous = await requests.claim({ userId: user.id, scope, requestId, payloadHash });
      if (previous !== null) return previous;
      const recording = await repository.lockRecording({ mediaId, userId: user.id }, client);
      if (!recording) throw notFound('Recording was not found.');
      if (recording.status !== 'ready' || recording.expired) throw conflict('Recording is not ready or has expired.');
      if (recording.used) throw conflict('Recording was already submitted.');
      const response = await repository.createAttempt(
        { taskId, userId: user.id, courseId: task.courseId, mediaId, requestId, payloadHash },
        client,
      );
      await requests.save({ userId: user.id, scope, requestId, response });
      return response;
    });
  } catch (error) {
    if (error.code === '23505') throw conflict('Attempt or request was already submitted.');
    throw error;
  }
}

export async function getAttempt({ user, input } = {}) {
  const attempt = await repository.getAttempt({ attemptId: input.params.attemptId, userId: user.id });
  if (!attempt) throw notFound('Your pronunciation attempt was not found.');
  return attempt;
}

export async function listAttempts({ user, input } = {}) {
  const { taskId, limit = 20, cursor } = input.query;
  const rows = await repository.listAttempts({
    userId: user.id,
    taskId: taskId?.toLowerCase(),
    cursor: uuidCursor(cursor),
    limit: limit + 1,
  });
  return toPage(rows, limit);
}

export async function saveEvaluation() {
  notImplemented('pronunciation.saveEvaluation');
}

function requirePronunciation(lesson, skill = 'pronunciation') {
  if (
    !isFeatureEnabled('pronunciation', lesson.capabilities, lesson.featureFlags) ||
    !isFeatureEnabled(skill, lesson.capabilities, lesson.featureFlags)
  ) {
    throw forbidden('Pronunciation is disabled for this course or language.');
  }
}

function toTask({ id, lessonId, text, audioUrl }) {
  return { id, lessonId, text, audioUrl };
}
