import { AppError } from '../../shared/errors/app-error.js';
import { withTransaction } from '../../database/transaction.js';
import { getCourse } from '../courses/courses.service.js';
import { isFeatureEnabled } from '../features/feature-catalog.js';
import { createRepository } from './lessons.repository.js';

// Nội dung bài học, học liệu nghe/đọc, điều kiện mở bài và revision.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê bài học theo khóa hoặc mô-đun.
export async function listLessons({ user, input } = {}) {
  const { courseId, unitId, cursor, limit = 20 } = input.query;
  if (cursor && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Cursor must be a valid lesson UUID.');
  }
  await getCourse({ user, input: { params: { courseId } } });
  const rows = await createRepository().listLessons({ courseId, unitId, cursor, limit: limit + 1 });
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

// Lấy nội dung bài đã phát hành, lọc đáp án và transcript cần ẩn.
export async function getLesson({ user, input } = {}) {
  await checkLessonAccess({ user, input });
  const lesson = await createRepository().getLesson({ lessonId: input.params.lessonId });
  if (!lesson || lesson.status !== 'published' || lesson.courseStatus !== 'published' || !lesson.languageEnabled) {
    throw new AppError(404, 'LESSON_NOT_FOUND', 'Published lesson was not found.');
  }
  return lessonResponse(lesson);
}

// Lấy tiến độ bài của người dùng.
// Cùng dữ liệu với GET /progress/lessons/:lessonId.
export async function getLessonProgress({ user, input } = {}) {
  const progress = await import('../progress/progress.service.js');
  return progress.getLessonProgress({ user, input });
}

// Kiểm tra ghi danh, tiên quyết và feature trước khi học.
export async function checkLessonAccess({ user, input } = {}) {
  const lesson = await createRepository().checkLessonAccess({ lessonId: input.params.lessonId, userId: user.id });
  if (!lesson || lesson.status !== 'published' || lesson.courseStatus !== 'published' || !lesson.languageEnabled
    || !['en', 'zh'].includes(lesson.languageCode) || lesson.purpose === 'assessment_bank') {
    throw new AppError(404, 'LESSON_NOT_FOUND', 'Accessible published lesson was not found.');
  }
  if (lesson.userStatus !== 'active' || !lesson.enrolled) {
    throw new AppError(403, 'ENROLLMENT_REQUIRED', 'Enroll in this course before accessing the lesson.');
  }
  if (!lesson.prerequisitesCompleted) throw new AppError(403, 'LESSON_LOCKED', 'Complete the prerequisite lessons first.');
  requireFeatures(lesson, lesson.exerciseSkills);
  return { lessonId: lesson.id, contentVersion: lesson.contentVersion };
}

// Phát hành revision sau khi kiểm tra học liệu và quyền biên tập.
export async function publishLesson({ user, input } = {}) {
  if (!user?.roles?.includes('content_admin')) throw new AppError(403, 'FORBIDDEN', 'Content administrator permission is required.');
  const { lessonId } = input.params;
  const { expectedVersion } = input.body;
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      const lesson = await repository.getLesson({ lessonId, lock: true });
      if (!lesson || lesson.courseStatus !== 'published' || !lesson.languageEnabled || !['en', 'zh'].includes(lesson.languageCode)) {
        throw new AppError(404, 'LESSON_NOT_FOUND', 'Lesson in a published course was not found.');
      }
      if (lesson.contentVersion !== expectedVersion) {
        throw new AppError(409, 'CONTENT_VERSION_CONFLICT', 'Content version does not match the lesson.');
      }
      if (lesson.status === 'published') return lessonResponse(lesson);
      if (lesson.status !== 'draft') throw new AppError(409, 'LESSON_ARCHIVED', 'Archived revisions cannot be published again.');
      requireFeatures(lesson, lesson.exercises.map((exercise) => exercise.skill));
      validatePublication(lesson);
      const published = await repository.publishLesson({ lessonId, expectedVersion, supersedesId: lesson.supersedesId });
      return lessonResponse(published);
    });
  } catch (error) {
    if (error.code === '23505') throw new AppError(409, 'PUBLICATION_CONFLICT', 'Another published lesson already occupies this position.');
    throw error;
  }
}

function requireFeatures(lesson, exerciseSkills) {
  const skills = new Set([lesson.skill, ...exerciseSkills]);
  skills.delete('mixed');
  for (const skill of skills) {
    if (!isFeatureEnabled(skill, lesson.capabilities, lesson.featureFlags)) {
      throw new AppError(403, 'FEATURE_DISABLED', 'Lesson skill is disabled for this course or language.');
    }
  }
}

function validatePublication(lesson) {
  if (lesson.importStatus !== 'approved') throw new AppError(422, 'CONTENT_NOT_APPROVED', 'Approve the content import before publication.');
  if (!lesson.exercises.length || lesson.exercises.some((exercise) =>
    !['writing', 'speaking', 'handwriting'].includes(exercise.type) && !exercise.hasKey)) {
    throw new AppError(422, 'INVALID_LESSON_CONTENT', 'A lesson needs exercises and answer keys for every objective exercise.');
  }
  const stimuli = lesson.content.stimuli ?? [];
  if (!Array.isArray(stimuli) || stimuli.length > 100 || stimuli.some((stimulus) => {
    if (!stimulus || !['text', 'audio', 'image'].includes(stimulus.type)) return true;
    const value = stimulus.type === 'text' ? stimulus.text : stimulus.mediaUrl ?? stimulus.mediaPath;
    const maxLength = stimulus.type === 'text' ? 50000 : 2048;
    return typeof value !== 'string' || !value.trim() || value.length > maxLength;
  })) {
    throw new AppError(422, 'INVALID_LESSON_CONTENT', 'Lesson stimuli must contain valid text or media.');
  }
  const stimulusIds = stimuli.filter((stimulus) => stimulus.id).map((stimulus) => stimulus.id);
  if (new Set(stimulusIds).size !== stimulusIds.length
    || lesson.exercises.some((exercise) => exercise.stimulusId && !stimulusIds.includes(exercise.stimulusId))) {
    throw new AppError(422, 'INVALID_LESSON_CONTENT', 'Exercise stimuli must refer to unique stimuli in this lesson.');
  }
  if (lesson.supersedesId && (!lesson.previous || lesson.previous.courseId !== lesson.courseId
    || lesson.previous.stableKey !== lesson.stableKey || lesson.previous.contentVersion >= lesson.contentVersion
    || !lesson.previous.publishedAt)) {
    throw new AppError(422, 'INVALID_LESSON_REVISION', 'The superseded lesson must be an earlier published revision of the same lesson.');
  }
}

function lessonResponse(lesson) {
  // Only these fields are public; answer keys, transcript and arbitrary metadata stay on the server.
  const stimuli = Array.isArray(lesson.content.stimuli) ? lesson.content.stimuli : [];
  return {
    id: lesson.id, courseId: lesson.courseId, unitId: lesson.unitId, title: lesson.title,
    contentVersion: lesson.contentVersion, status: lesson.status,
    content: { stimuli: stimuli.filter((stimulus) => stimulus && ['text', 'audio', 'image'].includes(stimulus.type))
      .map((stimulus) => stimulus.type === 'text'
        ? { type: stimulus.type, text: stimulus.text }
        : { type: stimulus.type, mediaUrl: stimulus.mediaUrl ?? stimulus.mediaPath }) },
  };
}
