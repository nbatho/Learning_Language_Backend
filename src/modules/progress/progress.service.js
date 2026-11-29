import * as repository from './progress.repository.js';
import { withTransaction } from '../../database/transaction.js';
import { conflict, forbidden, notFound, validationError } from '../../shared/errors/app-error.js';
import { createRequestLog, hashPayload, requestUuid } from '../../shared/idempotency.js';

// Tiến độ theo khóa, phiên học và thống kê tuần/tháng; tách loại kết quả.
// `pool` is only passed by tests; routes use the shared pool.

// No time is credited after this long without a heartbeat (clients send one every 30 s).
export const HEARTBEAT_TIMEOUT_SECONDS = 120;
const START_SCOPE = 'study_session.start';
// Stats dates stay inside what JS Date and PostgreSQL both handle (same range as planner).
const MIN_SUPPORTED_DATE = '1970-01-01';
const MAX_SUPPORTED_DATE = '2099-12-31';

const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

async function requireCourse({ userId, courseId }, db) {
  const access = await repository.getCourseAccess({ userId, courseId }, db);
  if (!access) throw notFound('Course was not found.');
  if (!access.enrolled) throw forbidden('Enroll in this course to see its progress.');
}

// Lấy tiến độ khóa học từ view và lượt học.
export async function getCourseProgress({ user, input, pool } = {}) {
  const { courseId } = input.params;
  await requireCourse({ userId: user.id, courseId }, pool);
  const { completedLessons, totalLessons } = await repository.getCourseProgress({ userId: user.id, courseId }, pool);
  return { courseId, completedLessons, totalLessons, percent: percent(completedLessons, totalLessons) ?? 0 };
}

// Lấy tiến độ bài, kể cả phiên mobile chưa hoàn thành.
// Phục vụ GET /lessons/:lessonId/progress (module lessons); progress không mount route riêng để tránh trùng.
export async function getLessonProgress({ user, input, pool } = {}) {
  const { lessonId } = input.params;
  const lesson = await repository.getLessonProgress({ userId: user.id, lessonId }, pool);
  if (!lesson) throw notFound('Lesson was not found.');
  if (!lesson.enrolled) throw forbidden('Enroll in this course to see its progress.');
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

// IANA names only: Intl reads "+07:00" as UTC+7 but PostgreSQL AT TIME ZONE reads it as POSIX (UTC-7).
function validTimezone(timezone) {
  try {
    const resolved = new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
    return Boolean(resolved) && !/^[+-]/.test(resolved);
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
    throw validationError('Invalid request data.', [
      { field: 'query.timezone', message: 'Must be an IANA time zone name such as Asia/Ho_Chi_Minh' },
    ]);
  }
  if (from < MIN_SUPPORTED_DATE || from > MAX_SUPPORTED_DATE) {
    throw validationError('Invalid request data.', [
      { field: 'query.from', message: `Must be between ${MIN_SUPPORTED_DATE} and ${MAX_SUPPORTED_DATE}` },
    ]);
  }
  if (courseId) await requireCourse({ userId: user.id, courseId }, pool);
  const to = nextDate(from);
  const breakdown = input.query.breakdown === 'true';
  const stats = await repository.getStats({ userId: user.id, courseId, from, to, timezone, breakdown }, pool);
  return {
    from,
    to,
    timezone,
    activeSeconds: stats.activeSeconds,
    completedLessons: stats.completedLessons,
    reviewedLexemes: stats.reviewedLexemes,
    accuracy: stats.accuracy === null ? null : Math.round(stats.accuracy * 1000) / 10,
    ...(breakdown ? { breakdown: stats.breakdown } : {}),
  };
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
  // learning_requests.client_request_id is a uuid; the contract accepts any readable ID.
  const requestId = requestUuid(`progress:${START_SCOPE}:${clientRequestId}`);
  const request = { userId: user.id, scope: START_SCOPE, requestId };
  return withTransaction(async (client) => {
    const requests = createRequestLog(client);
    await repository.lockUser({ userId: user.id }, client);
    const previous = await requests.claim({
      ...request,
      payloadHash: hashPayload({ courseId, resourceKind }),
      onConflict: () => conflict('This clientRequestId was already used for a different session.'),
    });
    if (previous !== null) {
      // A retry gets the session as it is now, not the snapshot saved when it was opened.
      const current = await repository.lockSession({ userId: user.id, sessionId: previous.id }, client);
      return current ? publicSession(current) : previous;
    }
    await requireCourse({ userId: user.id, courseId }, client);
    await repository.closeActiveSession({ userId: user.id }, client);
    const session = await repository.createSession({ userId: user.id, courseId, resourceKind }, client);
    await requests.save({ ...request, response: session });
    return session;
  }, pool);
}

async function lockOwnSession({ userId, sessionId }, db) {
  const session = await repository.lockSession({ userId, sessionId }, db);
  if (!session) throw notFound('Study session was not found.');
  return session;
}

const publicSession = ({ idleSeconds, ...session }) => session;

// Cập nhật thời gian hoạt động từ heartbeat.
// Credit never exceeds the time since the last heartbeat; a session silent for too long is closed.
export async function heartbeatStudySession({ user, input, pool } = {}) {
  const { sessionId } = input.params;
  const { activeSeconds } = input.body;
  return withTransaction(async (client) => {
    const session = await lockOwnSession({ userId: user.id, sessionId }, client);
    if (session.status === 'ended') throw conflict('This study session has ended. Start a new one.');
    if (session.idleSeconds > HEARTBEAT_TIMEOUT_SECONDS) {
      return repository.endSession({ sessionId, atLastHeartbeat: true }, client);
    }
    // now() is the transaction start: a concurrent heartbeat that took the lock first can leave idleSeconds < 0.
    const creditedSeconds = Math.min(activeSeconds, Math.max(0, Math.floor(session.idleSeconds)));
    return repository.recordHeartbeat({ sessionId, creditedSeconds }, client);
  }, pool);
}

// Đóng phiên học và chốt thời lượng hợp lệ. Gọi lại khi đã đóng chỉ trả về phiên.
export async function endStudySession({ user, input, pool } = {}) {
  const { sessionId } = input.params;
  return withTransaction(async (client) => {
    const session = await lockOwnSession({ userId: user.id, sessionId }, client);
    if (session.status === 'ended') return publicSession(session);
    return repository.endSession(
      { sessionId, atLastHeartbeat: session.idleSeconds > HEARTBEAT_TIMEOUT_SECONDS },
      client,
    );
  }, pool);
}
