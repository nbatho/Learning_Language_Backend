import {
  array,
  date,
  dateTime,
  get,
  integer,
  object,
  optional,
  post,
  put,
  ref,
  str,
  uuid,
} from '../../shared/contract.js';

const scheduleWindow = object({ weekday: integer(1, 7), start: str(5), end: str(5) });

export const schemas = {
  StudyPlan: object({
    id: uuid,
    courseId: uuid,
    status: str(40),
    timezone: str(100),
    weeklyMinutes: integer(),
    availability: array(scheduleWindow),
    version: integer(),
  }),
  PlanTask: object({
    id: uuid,
    planId: uuid,
    title: str(200),
    startsAt: dateTime,
    endsAt: dateTime,
    status: str(40),
    scheduleVersion: integer(),
  }),
};

export const routes = [
  get('/tasks', 'listTasks', 'Lịch nhiệm vụ', {
    query: object({ courseId: uuid, from: date, to: date }),
    data: array(ref('PlanTask')),
  }),
  get('/plans/:courseId', 'getPlan', 'Kế hoạch học', { data: ref('StudyPlan') }),
  put('/plans/:courseId/goals', 'saveGoals', 'Lưu mục tiêu', {
    body: object({
      weeklyMinutes: integer(1, 10080),
      targetDate: optional(date),
      expectedVersion: optional(integer()),
    }),
    data: ref('StudyPlan'),
  }),
  put('/plans/:courseId/availability', 'updateAvailability', 'Cập nhật khung rảnh', {
    body: object({ timezone: str(100), windows: array(scheduleWindow, 50), expectedVersion: integer() }),
    data: ref('StudyPlan'),
  }),
  post('/plans/:courseId/tasks/generate', 'generateTasks', 'Lập lịch nhiệm vụ', {
    body: object({ from: date, to: date, expectedVersion: integer() }),
    data: array(ref('PlanTask')),
  }),
  post('/tasks/:taskId/reschedule', 'rescheduleTask', 'Dời nhiệm vụ', {
    body: object({ startsAt: dateTime, endsAt: dateTime, expectedVersion: integer() }),
    data: ref('PlanTask'),
  }),
  post('/plans/:courseId/pause', 'pausePlan', 'Tạm dừng kế hoạch', { data: ref('StudyPlan') }),
  post('/plans/:courseId/resume', 'resumePlan', 'Tiếp tục kế hoạch', { data: ref('StudyPlan') }),
];
