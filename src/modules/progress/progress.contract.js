import {
  date,
  dateTime,
  get,
  integer,
  nullable,
  number,
  object,
  optional,
  post,
  ref,
  requestId,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

const statsQuery = object({ courseId: optional(uuid), from: date, timezone: str(100) });
const resourceKind = values('lesson', 'review', 'pronunciation', 'game', 'assessment', 'self_practice');

export const schemas = {
  LessonProgress: object({
    lessonId: uuid,
    completedAt: nullable(dateTime),
    attemptCount: integer(),
    bestScore: nullable(number()),
    status: str(40),
  }),
  CourseProgress: object({ courseId: uuid, completedLessons: integer(), totalLessons: integer(), percent: number() }),
  Stats: object({
    from: date,
    to: date,
    timezone: str(100),
    activeSeconds: integer(),
    completedLessons: integer(),
    reviewedLexemes: integer(),
    accuracy: nullable(number()),
  }),
  StudySession: object({ id: uuid, courseId: uuid, status: str(40), startedAt: dateTime, activeSeconds: integer() }),
};

export const routes = [
  get('/courses/:courseId', 'getCourseProgress', 'Tiến độ khóa học', { data: ref('CourseProgress') }),
  get('/lessons/:lessonId', 'getLessonProgress', 'Tiến độ bài học', { data: ref('LessonProgress') }),
  get('/stats/weekly', 'getWeeklyStats', 'Thống kê tuần', { query: statsQuery, data: ref('Stats') }),
  get('/stats/monthly', 'getMonthlyStats', 'Thống kê tháng', { query: statsQuery, data: ref('Stats') }),
  post('/study-sessions', 'startStudySession', 'Bắt đầu phiên học', {
    body: object({ courseId: uuid, resourceKind: optional(resourceKind), clientRequestId: requestId }),
    data: ref('StudySession'),
  }),
  post('/study-sessions/:sessionId/heartbeat', 'heartbeatStudySession', 'Gửi heartbeat phiên học', {
    body: object({ activeSeconds: integer(0, 120) }),
    data: ref('StudySession'),
  }),
  post('/study-sessions/:sessionId/end', 'endStudySession', 'Kết thúc phiên học', { data: ref('StudySession') }),
];
