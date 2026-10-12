import { createHash } from 'node:crypto';
import { createRepository } from './progress.repository.js';
import { withTransaction } from '../../database/transaction.js';
import { AppError } from '../../shared/errors/app-error.js';

// Tiến độ theo khóa, phiên học và thống kê tuần/tháng; tách loại kết quả.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// `pool` is only passed by tests; routes use the shared pool.

// No time is credited after this long without a heartbeat (clients send one every 30 s).
export const HEARTBEAT_TIMEOUT_SECONDS = 120;
const START_SCOPE = 'study_session.start';

const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

async function requireCourse(repository, { userId, courseId }) {
  const access = await repository.getCourseAccess({ userId, courseId });
  if (!access) throw new AppError(404, 'COURSE_NOT_FOUND', 'Course was not found.');
  if (!access.enrolled) throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to see its progress.');
}

// Lấy tiến độ khóa học từ view và lượt học.
export async function getCourseProgress({ user, input, pool } = {}) {
  const { courseId } = input.params;
  const repository = createRepository(pool);
  await requireCourse(repository, { userId: user.id, courseId });
  const { completedLessons, totalLessons } = await repository.getCourseProgress({ userId: user.id, courseId });
  return { courseId, completedLessons, totalLessons, percent: percent(completedLessons, totalLessons) ?? 0 };
}

// Lấy tiến độ bài, kể cả phiên mobile chưa hoàn thành.
export async function getLessonProgress({ user, input, pool } = {}) {
  const { lessonId } = input.params;
  const lesson = await createRepository(pool).getLessonProgress({ userId: user.id, lessonId });
  if (!lesson) throw new AppError(404, 'LESSON_NOT_FOUND', 'Lesson was not found.');
  if (!lesson.enrolled) throw new AppError(403, 'NOT_ENROLLED', 'Enroll in this course to see its progress.');
  const { progress } = lesson;
  return {
    lessonId,
    completedAt: progress?.completedAt ?? null,
    attemptCount: progress?.attemptCount ?? 0,
    bestScore: progress?.attemptCount ? percent(progress.bestCorrect, progress.totalItems) : null,
    // A row without completion means an unfinished mobile run or self-practice only.
    status: progress?.completedAt ? 'completed' : progress ? 'in_progress' : 'not_started',
  };
}

function validTimezone(timezone) {
  try {
    return Boolean(new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone);
  } catch {
    return false;
  }
}

// Calendar arithmetic on the date only; the time zone is applied in SQL.
function addDays(date, days) {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function addMonth(date) {
  const [year, month, day] = date.split('-').map(Number);
  // 31 January + 1 month = 28/29 February, not 2/3 March.
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

async function getStats({ user, input, pool }, nextDate) {
  const { courseId = null, from, timezone } = input.query;
  if (!validTimezone(timezone)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Invalid request data.', [{ field: 'query.timezone', message: 'Unknown IANA time zone' }]);
  }
  const repository = createRepository(pool);
  if (courseId) await requireCourse(repository, { userId: user.id, courseId });
  const to = nextDate(from);
  const stats = await repository.getStats({ userId: user.id, courseId, from, to, timezone });
  return { from, to, timezone, activeSeconds: stats.activeSeconds, completedLessons: stats.completedLessons,
    reviewedLexemes: stats.reviewedLexemes, accuracy: stats.accuracy === null ? null : Math.round(stats.accuracy * 1000) / 10 };
}

// Tổng hợp thống kê theo tuần và múi giờ. Khoảng [from, to) gồm 7 ngày.
export async function getWeeklyStats(context = {}) {
  return getStats(context, (from) => addDays(from, 7));
}

// Tổng hợp thống kê theo tháng và múi giờ. Khoảng [from, to) kéo dài một tháng lịch.
export async function getMonthlyStats(context = {}) {
  return getStats(context, addMonth);
}

// Mở phiên học của người dùng. Phiên đang mở trước đó được đóng tại heartbeat cuối.
export async function startStudySession({ user, input, pool } = {}) {
  const { courseId, resourceKind = 'lesson', clientRequestId } = input.body;
  const payloadHash = createHash('sha256').update(JSON.stringify({ courseId, resourceKind })).digest('hex');
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockUser({ userId: user.id });
    const previous = await repository.claimRequest({ userId: user.id, scope: START_SCOPE, clientRequestId, payloadHash });
    if (previous?.conflict) {
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This clientRequestId was already used for a different session.');
    }
    if (previous) return previous.response;
    await requireCourse(repository, { userId: user.id, courseId });
    await repository.closeActiveSession({ userId: user.id });
    const session = await repository.createSession({ userId: user.id, courseId, resourceKind });
    await repository.saveResponse({ userId: user.id, scope: START_SCOPE, clientRequestId, response: session });
    return session;
  }, pool);
}

async function lockOwnSession(repository, { userId, sessionId }) {
  const session = await repository.lockSession({ userId, sessionId });
  if (!session) throw new AppError(404, 'SESSION_NOT_FOUND', 'Study session was not found.');
  return session;
}

const publicSession = ({ idleSeconds, ...session }) => session;

// Cập nhật thời gian hoạt động từ heartbeat.
// Credit never exceeds the time since the last heartbeat; a session silent for too long is closed.
export async function heartbeatStudySession({ user, input, pool } = {}) {
  const { sessionId } = input.params;
  const { activeSeconds } = input.body;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const session = await lockOwnSession(repository, { userId: user.id, sessionId });
    if (session.status === 'ended') throw new AppError(409, 'SESSION_ENDED', 'This study session has ended. Start a new one.');
    if (session.idleSeconds > HEARTBEAT_TIMEOUT_SECONDS) {
      return repository.endSession({ sessionId, atLastHeartbeat: true });
    }
    const creditedSeconds = Math.min(activeSeconds, Math.floor(session.idleSeconds));
    return repository.recordHeartbeat({ sessionId, creditedSeconds });
  }, pool);
}

// Đóng phiên học và chốt thời lượng hợp lệ. Gọi lại khi đã đóng chỉ trả về phiên.
export async function endStudySession({ user, input, pool } = {}) {
  const { sessionId } = input.params;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const session = await lockOwnSession(repository, { userId: user.id, sessionId });
    if (session.status === 'ended') return publicSession(session);
    return repository.endSession({ sessionId, atLastHeartbeat: session.idleSeconds > HEARTBEAT_TIMEOUT_SECONDS });
  }, pool);
}
