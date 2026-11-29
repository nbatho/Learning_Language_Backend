import {
  array,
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

const statsQuery = object({
  courseId: optional(uuid),
  breakdown: optional(values('true')),
  from: { ...date, description: 'First local day of the range; supported dates: 1970-01-01 through 2099-12-31.' },
  timezone: {
    ...str(100),
    description: 'IANA time zone name, e.g. Asia/Ho_Chi_Minh. UTC offsets such as +07:00 are rejected.',
  },
});
const statsDescription =
  'Range [from, to) in the given time zone; `to` is excluded. completedLessons counts each regular lesson once, at its first completion.';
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
    breakdown: optional(
      object({
        days: array(object({ date, activeSeconds: integer() }), 31),
        gradedAssessments: integer(),
        averageAssessmentScore: nullable(number()),
      }),
    ),
  }),
  StudySession: object({ id: uuid, courseId: uuid, status: str(40), startedAt: dateTime, activeSeconds: integer() }),
};

export const routes = [
  get('/courses/:courseId', 'getCourseProgress', 'Tiến độ khóa học', { data: ref('CourseProgress') }),
  get('/stats/weekly', 'getWeeklyStats', 'Thống kê tuần', {
    description: `${statsDescription} A week is 7 days starting at from (any weekday).`,
    query: statsQuery,
    data: ref('Stats'),
  }),
  get('/stats/monthly', 'getMonthlyStats', 'Thống kê tháng', {
    description: `${statsDescription} A month ends on the same day of the next month (31 Jan → 28/29 Feb).`,
    query: statsQuery,
    data: ref('Stats'),
  }),
  post('/study-sessions', 'startStudySession', 'Bắt đầu phiên học', {
    description:
      'Opening a session ends the open one at its last heartbeat. Retrying with the same clientRequestId and payload returns the same session in its current state; a different payload returns 409.',
    body: object({ courseId: uuid, resourceKind: optional(resourceKind), clientRequestId: requestId }),
    data: ref('StudySession'),
  }),
  post('/study-sessions/:sessionId/heartbeat', 'heartbeatStudySession', 'Gửi heartbeat phiên học', {
    description:
      'Credits at most the seconds since the previous heartbeat. After 120 s without a heartbeat the session is ended and 200 is returned with status "ended"; a heartbeat to an ended session returns 409.',
    body: object({ activeSeconds: integer(0, 120) }),
    data: ref('StudySession'),
  }),
  post('/study-sessions/:sessionId/end', 'endStudySession', 'Kết thúc phiên học', {
    description: 'Idempotent: ending an ended session returns it unchanged.',
    data: ref('StudySession'),
  }),
];
