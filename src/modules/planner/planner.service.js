import { createRepository } from './planner.repository.js';
import { withTransaction } from '../../database/transaction.js';
import { conflict, forbidden, notFound, validationError } from '../../shared/errors/app-error.js';
import { MAX_ATTEMPTS } from '../assessments/assessments.service.js';
import { getPool } from '../../database/pool.js';
import { logger } from '../../shared/logger.js';

// Mục tiêu, múi giờ, khung rảnh, lập lịch nhiệm vụ, dời buổi và tạm dừng.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
//
// Quy ước thời gian:
// - weekday theo ISO: 1 = thứ Hai … 7 = Chủ nhật; giờ "HH:mm" theo múi giờ của kế hoạch.
// - from/to là ngày địa phương, bao gồm cả hai đầu: [from 00:00, to+1 00:00) tại timezone kế hoạch.
//   Task thuộc ngày nó bắt đầu. Biên được tính ở đây, không phụ thuộc timezone máy chủ/DB.
// - Task lưu thời điểm tuyệt đối. Đổi timezone/khung rảnh không dời task đã xếp; chỉ áp dụng cho
//   lần lập lịch sau. Client dời từng task bằng reschedule.
// Mọi thao tác ghi khóa user trước rồi enrollment, plan, task: thay đổi lịch của một người học
// chạy tuần tự, kể cả giữa các khóa học, nên kiểm tra chồng lịch không bị hai request vượt qua.

// Một lần xem/lập lịch tối đa 31 ngày; mảng PlanTask trong contract tối đa 100 phần tử.
export const MAX_RANGE_DAYS = 31;
// Leave room for day/week boundary arithmetic; scheduling is limited to a rolling year.
const MIN_SUPPORTED_DATE = '1970-01-01';
const MAX_SUPPORTED_DATE = '2099-12-31';
const MAX_PLAN_AHEAD_DAYS = 365;
export const MAX_TASKS = 100;
// Một task kéo dài tối đa 180 phút, như giới hạn estimated_minutes của DB.
const MAX_TASK_MINUTES = 180;
// TODO: Các tham số dưới đây là giá trị tạm, chưa có quyết định sản phẩm: nhắc trước giờ học bao
// lâu, mỗi thẻ ôn mất bao lâu, buổi ôn ngắn/dài nhất, bước lưới giờ khi xếp từ thời điểm hiện tại.
// Đổi giá trị chỉ ảnh hưởng các lần xếp/dời sau, không sửa task hoặc nhắc đã tạo.
// docs/decisions-pending.md §10 (chốt 26/11/2026): các con số dưới đây là chính thức. Thời gian nhắc là mặc định;
// người học đổi được qua notification preferences (reminderLeadMinutes).
export const REMINDER_LEAD_MINUTES = 15;
// §12: luyện phát âm được xếp ngay sau bài học có bài phát âm, cùng ngày nếu còn chỗ.
export const PRONUNCIATION_MINUTES = 5;
const REVIEW_SECONDS_PER_CARD = 30;
const REVIEW_MINUTES = { min: 5, max: 30 };
const SLOT_STEP_MINUTES = 5;
const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';
const OPEN_STATUSES = new Set(['draft', 'active', 'paused']);
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const START_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
// 24:00 is accepted as the end of a window that runs until midnight.
const END_TIME = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;
// IANA names only: PostgreSQL reads offsets such as '+07:00' as POSIX zones with the sign inverted.
const ZONE_NAME = /^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/;

const invalid = (details) => validationError('Invalid request data.', details);
const invalidField = (field, message) => invalid([{ field, message }]);
const planNotFound = () => notFound('Study plan was not found for this course.');
const planClosed = () => conflict('This study plan is completed or cancelled.');
const planPaused = () => conflict('Resume the study plan before changing its schedule.');
const versionConflict = () => conflict('The study plan was changed elsewhere. Reload it and try again.');
const taskVersionConflict = () => conflict('The task was moved elsewhere. Reload it and try again.');
const scheduleConflict = () => conflict('The time overlaps another scheduled task.');
const activePlanExists = () => conflict('Another study plan of this course is active.');

function validTimezone(timezone) {
  if (typeof timezone !== 'string' || !ZONE_NAME.test(timezone)) return false;
  try {
    return Boolean(new Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions().timeZone);
  } catch {
    return false;
  }
}

// Calendar arithmetic on the date only; the time zone is applied by zoneOf().
const dayIndex = (date) => {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
};
const dateAt = (index) => new Date(index * DAY_MS).toISOString().slice(0, 10);
const addDays = (date, days) => dateAt(dayIndex(date) + days);
const isoWeekday = (date) => ((new Date(dayIndex(date) * DAY_MS).getUTCDay() + 6) % 7) + 1;
const mondayOf = (date) => addDays(date, 1 - isoWeekday(date));

// Conversions between instants (ms) and wall-clock time of one IANA zone.
function zoneOf(timezone) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = (ms) =>
    Object.fromEntries(
      format
        .formatToParts(new Date(ms))
        .filter(({ type }) => type !== 'literal')
        .map(({ type, value }) => [type, Number(value)]),
    );
  const offset = (ms) => {
    const p = parts(ms);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
  };
  return {
    dateOf(ms) {
      const p = parts(ms);
      return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
    },
    // DST: a wall time that occurs twice resolves to the earlier ('compatible', 'earlier') or the later
    // instant ('later'); a wall time skipped by the clock moves after the gap ('compatible', 'later')
    // or before it ('earlier'). Window starts use 'later' and ends 'earlier', so a window never
    // covers time outside its wall-clock range; day boundaries use 'compatible'.
    instant(date, time = '00:00', resolve = 'compatible') {
      const [year, month, day] = date.split('-').map(Number);
      const [hour, minute] = time.split(':').map(Number);
      const local = Date.UTC(year, month - 1, day, hour, minute);
      const before = offset(local - DAY_MS);
      const after = offset(local + DAY_MS);
      const valid = [...new Set([before, after])].map((o) => local - o).filter((ms) => offset(ms) === local - ms);
      if (valid.length) return resolve === 'later' ? Math.max(...valid) : Math.min(...valid);
      return resolve === 'earlier' ? local - after : local - before;
    },
  };
}

const periodStart = (date, cycle) => (cycle === 'weekly' ? mondayOf(date) : `${date.slice(0, 7)}-01`);
const nextPeriod = (start, cycle) =>
  cycle === 'weekly'
    ? addDays(start, 7)
    : new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)), 1)).toISOString().slice(0, 10);

async function assignPeriodicAssessments({ repository, userId, courseId, plan, zone, from, to, nowMs }) {
  const cycle = plan.assessmentCycle;
  if (cycle !== 'weekly' && cycle !== 'monthly') return;
  const today = zone.dateOf(nowMs);
  const afterTarget = addDays(plan.targetDate, 1);
  for (let start = periodStart(from, cycle); start <= to; start = nextPeriod(start, cycle)) {
    const next = nextPeriod(start, cycle);
    const end = next < afterTarget ? next : afterTarget;
    await repository.assignPeriodicAssessment({
      userId,
      courseId,
      key: `periodic:${cycle}:${start}`,
      periodStart: new Date(zone.instant(start)),
      opensAt: new Date(zone.instant(start < today ? today : start)),
      dueAt: new Date(zone.instant(end)),
    });
  }
}

// Instants of one local day's windows. Touching windows (18:00–19:00, 19:00–20:00) form one stretch.
function windowsOn(zone, availability, date) {
  return availability
    .filter(({ weekday }) => weekday === isoWeekday(date))
    .map(({ start, end }) => [zone.instant(date, start, 'later'), zone.instant(date, end, 'earlier')])
    .filter(([start, end]) => end > start)
    .reduce((merged, window) => {
      const last = merged.at(-1);
      if (last && window[0] <= last[1]) last[1] = Math.max(last[1], window[1]);
      else merged.push(window);
      return merged;
    }, []);
}

function assertSupportedDate(date, field) {
  if (date < MIN_SUPPORTED_DATE || date > MAX_SUPPORTED_DATE) {
    throw invalidField(field, `Must be between ${MIN_SUPPORTED_DATE} and ${MAX_SUPPORTED_DATE}`);
  }
}

function assertWithinHorizon(date, field, timezone, now) {
  assertSupportedDate(date, field);
  const today = zoneOf(timezone).dateOf(now.getTime());
  if (date > addDays(today, MAX_PLAN_AHEAD_DAYS)) {
    throw invalidField(field, `Must be no more than ${MAX_PLAN_AHEAD_DAYS} days ahead in the plan time zone`);
  }
}

function checkRange(from, to, location) {
  assertSupportedDate(from, `${location}.from`);
  assertSupportedDate(to, `${location}.to`);
  if (from > to) throw invalidField(`${location}.to`, 'Must be on or after from');
  if (dayIndex(to) - dayIndex(from) + 1 > MAX_RANGE_DAYS) {
    throw invalidField(`${location}.to`, `The range covers at most ${MAX_RANGE_DAYS} days`);
  }
}

// Migration 006 copied old rows as { id, weekday, startTime: 'HH:mm:ss', endTime }; new ones are
// { weekday, start, end }. Both read as { weekday, start, end } sorted by day and time.
function normalizeAvailability(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((slot) => ({
      weekday: slot?.weekday,
      start: String(slot?.start ?? slot?.startTime ?? '').slice(0, 5),
      end: String(slot?.end ?? slot?.endTime ?? '').slice(0, 5),
    }))
    .filter(
      ({ weekday, start, end }) =>
        Number.isInteger(weekday) &&
        weekday >= 1 &&
        weekday <= 7 &&
        START_TIME.test(start) &&
        END_TIME.test(end) &&
        start < end,
    )
    .sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start));
}

const weeklyMinutesOf = (plan) =>
  Number.isInteger(plan.weeklyMinutes) && plan.weeklyMinutes > 0 ? plan.weeklyMinutes : 0;

function toStudyPlan(plan) {
  return {
    id: plan.id,
    courseId: plan.courseId,
    status: plan.status,
    timezone: plan.timezone,
    weeklyMinutes: weeklyMinutesOf(plan),
    assessmentCycle: plan.assessmentCycle,
    targetDate: plan.targetDate,
    progress: plan.progress,
    availability: normalizeAvailability(plan.availability),
    version: plan.version,
  };
}

async function loadPlan({ userId, courseId, lock = false }, db) {
  const repository = createRepository(db);
  const access = await repository.getPlan({ userId, courseId, lock });
  if (!access) throw notFound('Course was not found.');
  if (!access.enrolled) throw forbidden('Enroll in this course to use its study plan.');
  if (!access.plannerEnabled) throw forbidden('The study planner is not enabled for this course.');
  if (await repository.syncTaskStatuses({ userId })) {
    access.plan = (await repository.getPlan({ userId, courseId })).plan;
  }
  return access;
}

async function requirePlan(context, db) {
  const access = await loadPlan(context, db);
  if (!access.plan) throw planNotFound();
  return access;
}

function assertOpen(plan) {
  if (!OPEN_STATUSES.has(plan.status)) throw planClosed();
}

function assertVersion(plan, expectedVersion) {
  if (plan.version !== expectedVersion) throw versionConflict();
}

// A repository write that matched no row: plan gone, in a status the write refuses, or stale.
// wrongStatus names the error for an open plan in another status.
function conflictError({ conflict, status }, wrongStatus = versionConflict) {
  if (conflict === 'missing') return planNotFound();
  if (conflict === 'overlap') return scheduleConflict();
  if (conflict === 'status') return OPEN_STATUSES.has(status) ? wrongStatus() : planClosed();
  return versionConflict();
}

function assertTargetDate(targetDate, timezone, now) {
  assertWithinHorizon(targetDate, 'body.targetDate', timezone, now);
  if (targetDate < zoneOf(timezone).dateOf(now.getTime())) {
    throw invalidField('body.targetDate', 'Must not be before today in the plan time zone');
  }
}

// A plan is scheduled only with a goal, a valid time zone and at least one window; with now, its
// target date must also not have passed.
function requireSchedulable(plan, now) {
  const details = [];
  if (!weeklyMinutesOf(plan)) details.push({ field: 'weeklyMinutes', message: 'Save a weekly goal first' });
  const zoneValid = validTimezone(plan.timezone);
  if (!zoneValid) details.push({ field: 'timezone', message: 'Unknown IANA time zone' });
  const availability = normalizeAvailability(plan.availability);
  if (!availability.length) details.push({ field: 'availability', message: 'Add at least one availability window' });
  if (now && zoneValid && plan.targetDate < zoneOf(plan.timezone).dateOf(now.getTime())) {
    details.push({ field: 'targetDate', message: 'The target date has passed; save a new goal first' });
  }
  if (now && zoneValid) {
    try {
      assertWithinHorizon(plan.targetDate, 'targetDate', plan.timezone, now);
    } catch (error) {
      if (error.status !== 422) throw error;
      details.push(...error.details);
    }
  }
  if (details.length) throw validationError('The study plan cannot be scheduled yet.', details);
  return availability;
}

// Lấy kế hoạch học của người dùng theo khóa.
export async function getPlan({ user, input, pool } = {}) {
  const { courseId } = input.params;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    const { plan } = await requirePlan({ userId: user.id, courseId, lock: true }, client);
    return toStudyPlan(plan);
  }, pool);
}

// Tạo hoặc cập nhật mục tiêu học.
// Không có kế hoạch mở: tạo bản nháp (cần targetDate, không gửi expectedVersion). Đã có: bắt buộc
// expectedVersion; targetDate bỏ trống thì giữ nguyên; không có gì đổi thì không tăng version.
// Kế hoạch mới lấy timezone hồ sơ người dùng.
// Đổi mục tiêu không sửa task đã xếp: task nằm sau targetDate mới hoặc vượt weeklyMinutes mới vẫn
// giữ nguyên để người học tự quyết (skip/cancel, hoặc dời về trước targetDate). Mục tiêu mới áp dụng
// cho generate (ngân sách tuần, ngày cuối) và reschedule (không sau targetDate, ngân sách tuần đích).
export async function saveGoals({ user, input, pool } = {}) {
  const { courseId } = input.params;
  const { weeklyMinutes, targetDate, expectedVersion, assessmentCycle } = input.body;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    const access = await loadPlan({ userId: user.id, courseId, lock: true }, client);
    const { plan, now } = access;
    if (!plan || !OPEN_STATUSES.has(plan.status)) {
      if (expectedVersion !== undefined) throw plan ? planClosed() : planNotFound();
      if (!targetDate) throw invalidField('body.targetDate', 'Required when creating a study plan');
      const timezone = validTimezone(access.userTimezone) ? access.userTimezone : DEFAULT_TIMEZONE;
      assertTargetDate(targetDate, timezone, now);
      const created = await repository.saveGoals({
        userId: user.id,
        courseId,
        weeklyMinutes,
        targetDate,
        timezone,
        assessmentCycle,
      });
      return toStudyPlan(created.plan);
    }
    if (expectedVersion === undefined) {
      throw conflict('A study plan already exists. Send expectedVersion to update it.');
    }
    assertVersion(plan, expectedVersion);
    if (targetDate) assertTargetDate(targetDate, validTimezone(plan.timezone) ? plan.timezone : DEFAULT_TIMEZONE, now);
    if (
      weeklyMinutes === weeklyMinutesOf(plan) &&
      (!targetDate || targetDate === plan.targetDate) &&
      (assessmentCycle === undefined || assessmentCycle === plan.assessmentCycle)
    )
      return toStudyPlan(plan);
    const saved = await repository.saveGoals({
      userId: user.id,
      courseId,
      planId: plan.id,
      expectedVersion,
      weeklyMinutes,
      targetDate,
      assessmentCycle,
    });
    if (saved.conflict) throw conflictError(saved);
    return toStudyPlan(saved.plan);
  }, pool);
}

function parseAvailability(timezone, windows) {
  const details = [];
  if (!validTimezone(timezone)) details.push({ field: 'body.timezone', message: 'Unknown IANA time zone' });
  windows.forEach(({ start, end }, index) => {
    if (!START_TIME.test(start))
      details.push({ field: `body.windows.${index}.start`, message: 'Expected HH:mm from 00:00 to 23:59' });
    if (!END_TIME.test(end))
      details.push({ field: `body.windows.${index}.end`, message: 'Expected HH:mm from 00:01 to 24:00' });
    else if (START_TIME.test(start) && start >= end)
      details.push({ field: `body.windows.${index}.end`, message: 'Must be later than start' });
  });
  if (details.length) throw invalid(details);
  const sorted = windows
    .map(({ weekday, start, end }, index) => ({ weekday, start, end, index }))
    .sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start) || a.index - b.index);
  // Touching windows (09:00–10:00, 10:00–11:00) are allowed; overlapping or repeated ones are not.
  sorted.forEach((window, i) => {
    const previous = sorted[i - 1];
    if (previous && previous.weekday === window.weekday && window.start < previous.end) {
      details.push({ field: `body.windows.${window.index}`, message: 'Overlaps another window on the same weekday' });
    }
  });
  if (details.length) throw invalid(details);
  return sorted.map(({ weekday, start, end }) => ({ weekday, start, end }));
}

// Lưu múi giờ và khung rảnh đã kiểm tra. windows = [] xóa mọi khung rảnh.
// Lưu lại đúng múi giờ và khung đang có thì không ghi, không tăng version.
// TODO: Chưa có chính sách cho task tương lai và nhắc học khi đổi timezone/khung rảnh (giữ, dời theo
// khung mới hay hủy task nằm ngoài khung). Hiện task và nhắc đã tạo giữ nguyên thời điểm tuyệt đối;
// khung mới chỉ áp dụng cho lần generate/reschedule sau.
export async function updateAvailability({ user, input, pool } = {}) {
  const { courseId } = input.params;
  const { timezone, windows, expectedVersion } = input.body;
  const availability = parseAvailability(timezone, windows);
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    const { plan } = await requirePlan({ userId: user.id, courseId, lock: true }, client);
    assertOpen(plan);
    assertVersion(plan, expectedVersion);
    const stored = Array.isArray(plan.availability)
      ? plan.availability.map((slot) => ({ weekday: slot?.weekday, start: slot?.start, end: slot?.end }))
      : null;
    if (timezone === plan.timezone && JSON.stringify(stored) === JSON.stringify(availability)) return toStudyPlan(plan);
    const saved = await repository.updateAvailability({
      userId: user.id,
      courseId,
      planId: plan.id,
      expectedVersion,
      timezone,
      availability,
    });
    if (saved.conflict) throw conflictError(saved);
    return toStudyPlan(saved.plan);
  }, pool);
}

// Earliest start inside the windows that overlaps no busy interval. busy is sorted by start.
function findSlot(windows, busy, length, notBefore) {
  for (const [windowStart, windowEnd] of windows) {
    let start = Math.max(windowStart, notBefore);
    for (const [busyStart, busyEnd] of busy) {
      if (busyEnd <= start) continue;
      if (busyStart >= start + length) break;
      start = busyEnd;
    }
    if (start + length <= windowEnd) return start;
  }
  return null;
}

// Xếp ôn tập SRS rồi bài học theo thứ tự chương trình vào khung rảnh của từng ngày.
// - Ngân sách tuần (ISO, theo timezone kế hoạch) = weeklyMinutes trừ task scheduled/completed đã có
//   trong tuần; không bao giờ vượt. Trần ngày = weeklyMinutes / số thứ có khung rảnh, để trải đều;
//   ngày còn trống vẫn nhận một mục dài hơn trần nếu tuần còn đủ phút.
// - Ôn tập: số thẻ mới đến hạn tới cuối ngày (chưa giao cho buổi ôn trước), 30 giây/thẻ, 5–30 phút.
//   Ngày đã có buổi ôn được coi là đã phủ các thẻ đến hạn tới ngày đó.
// - Bài học giữ thứ tự: bài đầu hàng đợi không xếp được thì dừng ngày đó, không nhảy cóc. Bài dài
//   hơn khung rảnh dài nhất hoặc hơn weeklyMinutes không bao giờ xếp được nên bị bỏ qua, không chặn
//   các bài sau.
// - Bài kiểm tra được giao (§12): xếp trước tiên mỗi ngày, trong [opensAt, dueAt], độ dài = thời lượng đề.
//   Có hạn nộp nên không bị ngân sách tuần/trần ngày chặn (vẫn chiếm phút của ngày/tuần đó).
// - Luyện phát âm (§12): PRONUNCIATION_MINUTES ngay sau bài học có bài phát âm, cùng ngày, theo ngân sách
//   như bài học; không còn chỗ thì bỏ qua, không chặn bài sau.
// Còn ngoài phạm vi: nhịp học theo target_date và bài tiên quyết ngoài thứ tự unit/position.
function placeTasks({ zone, days, dayEnds, availability, weeklyMinutes, context, notBefore, capacity }) {
  const dailyCap = Math.ceil(weeklyMinutes / new Set(availability.map(({ weekday }) => weekday)).size);
  // Longest wall-clock stretch of any weekday; availability is sorted by weekday and start.
  const clock = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  let longest = 0;
  let stretch = null;
  for (const { weekday, start, end } of availability) {
    if (stretch && stretch.weekday === weekday && clock(start) <= stretch.end)
      stretch.end = Math.max(stretch.end, clock(end));
    else stretch = { weekday, start: clock(start), end: clock(end) };
    longest = Math.max(longest, stretch.end - stretch.start);
  }
  const busy = context.busy.map(({ startsAt, endsAt }) => [startsAt.getTime(), endsAt.getTime()]);
  const dayUsed = new Map();
  const weekUsed = new Map();
  const reviewDays = new Set();
  const add = (map, key, minutes) => map.set(key, (map.get(key) ?? 0) + minutes);
  for (const task of context.planTasks) {
    if (task.status !== 'scheduled' && task.status !== 'completed') continue;
    const date = zone.dateOf(task.startsAt.getTime());
    add(dayUsed, date, task.minutes);
    add(weekUsed, mondayOf(date), task.minutes);
    if (task.kind === 'review') reviewDays.add(date);
  }
  const lessons = context.lessons.filter(({ minutes }) => minutes <= Math.min(longest, weeklyMinutes));
  const assessments = (context.assessments ?? []).filter(({ minutes }) => minutes <= longest);
  const created = [];
  let allotted = 0;
  days.forEach((date, index) => {
    const windows = windowsOn(zone, availability, date);
    const dueCards = context.dueByDay[index];
    if (reviewDays.has(date)) allotted = Math.max(allotted, dueCards);
    if (!windows.length) return;
    const week = mondayOf(date);
    // budget: false for tasks with their own deadline (assessments); after/until bound the slot.
    const place = (kind, minutes, ids = {}, { budget = true, after = notBefore, until = dayEnds[index] } = {}) => {
      if (created.length >= capacity) return false;
      const usedToday = dayUsed.get(date) ?? 0;
      const fits =
        !budget ||
        (minutes <= weeklyMinutes - (weekUsed.get(week) ?? 0) && (usedToday === 0 || minutes <= dailyCap - usedToday));
      if (!fits) return false;
      const start = findSlot(windows, busy, minutes * MINUTE_MS, Math.max(notBefore, after));
      if (start === null || start + minutes * MINUTE_MS > Math.min(dayEnds[index], until)) return false;
      const end = start + minutes * MINUTE_MS;
      const at = busy.findIndex(([busyStart]) => busyStart > start);
      busy.splice(at === -1 ? busy.length : at, 0, [start, end]);
      add(dayUsed, date, minutes);
      add(weekUsed, week, minutes);
      created.push({
        kind,
        lesson_id: ids.lessonId ?? null,
        assessment_id: ids.assessmentId ?? null,
        assignment_id: ids.assignmentId ?? null,
        pronunciation_task_id: ids.pronunciationTaskId ?? null,
        estimated_minutes: minutes,
        scheduled_at: new Date(start).toISOString(),
        due_at: new Date(end).toISOString(),
      });
      return true;
    };
    for (let i = 0; i < assessments.length;) {
      const { assignmentId, assessmentId, minutes, opensAt, dueAt } = assessments[i];
      const placed = place(
        'assessment',
        minutes,
        { assessmentId, assignmentId },
        {
          budget: false,
          after: new Date(opensAt).getTime(),
          until: new Date(dueAt).getTime(),
        },
      );
      if (placed) assessments.splice(i, 1);
      else i += 1;
    }
    const newlyDue = dueCards - allotted;
    if (newlyDue > 0) {
      const minutes = Math.min(
        REVIEW_MINUTES.max,
        Math.max(REVIEW_MINUTES.min, Math.ceil((newlyDue * REVIEW_SECONDS_PER_CARD) / 60)),
      );
      if (place('review', minutes)) allotted = dueCards;
    }
    while (lessons.length && place('lesson', lessons[0].minutes, { lessonId: lessons[0].id })) {
      const { pronunciationTaskId } = lessons.shift();
      if (pronunciationTaskId) place('pronunciation', PRONUNCIATION_MINUTES, { pronunciationTaskId });
    }
  });
  return created;
}

// Lập lịch nhiệm vụ, kiểm tra xung đột và version.
// Trả mọi task của kế hoạch bắt đầu trong [from, to]; gọi lại với version mới không tạo trùng.
// Task đã có (đã hoàn thành, đã dời tay hoặc đã lỡ) không bị sửa. Kế hoạch nháp được kích hoạt khi
// có task đầu tiên; không có nội dung thì không tạo task giả và không tăng version.
export const generateTasks = (context = {}) => scheduleTasks(context, false);
export const previewTasks = (context = {}) => scheduleTasks(context, true);

async function scheduleTasks({ user, input, pool, recurringPlanId }, preview) {
  const { courseId } = input.params;
  const { from, to, expectedVersion } = input.body;
  checkRange(from, to, 'body');
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    // Preview uses the same reconciled task state as generation. Undo the reconciliation before returning.
    if (preview) await client.query('SAVEPOINT preview_schedule');
    const access = await requirePlan({ userId: user.id, courseId, lock: true }, client);
    const { plan, now } = access;
    if (recurringPlanId && (!access.assessmentEnabled || plan.id !== recurringPlanId || plan.status !== 'active'))
      return [];
    assertOpen(plan);
    if (plan.status === 'paused') throw planPaused();
    assertVersion(plan, expectedVersion);
    const availability = requireSchedulable(plan, now);
    const zone = zoneOf(plan.timezone);
    const nowMs = now.getTime();
    assertWithinHorizon(from, 'body.from', plan.timezone, now);
    assertWithinHorizon(to, 'body.to', plan.timezone, now);
    if (from < zone.dateOf(nowMs)) throw invalidField('body.from', 'Must not be before today in the plan time zone');
    const last = to < plan.targetDate ? to : plan.targetDate;
    if (from > last) throw invalidField('body.from', 'Must not be after the plan target date');

    const days = [];
    for (let date = from; date <= last; date = addDays(date, 1)) days.push(date);
    const dayEnds = days.map((date) => zone.instant(addDays(date, 1)));
    const lo = new Date(zone.instant(from));
    const hi = new Date(zone.instant(addDays(to, 1)));
    if (access.assessmentEnabled) {
      await assignPeriodicAssessments({ repository, userId: user.id, courseId, plan, zone, from, to: last, nowMs });
    }
    const context = await repository.getGenerationContext({
      userId: user.id,
      courseId,
      planId: plan.id,
      languageCode: access.languageCode,
      srsEnabled: access.srsEnabled,
      assessmentEnabled: access.assessmentEnabled,
      pronunciationEnabled: access.pronunciationEnabled,
      maxAttempts: MAX_ATTEMPTS,
      onlyPeriodic: Boolean(recurringPlanId),
      lo,
      hi: new Date(dayEnds.at(-1)),
      weekLo: new Date(zone.instant(mondayOf(from))),
      weekHi: new Date(zone.instant(addDays(mondayOf(to), 7))),
      dayEnds: dayEnds.map((ms) => new Date(ms)),
      limit: MAX_TASKS,
    });
    const inRange = context.planTasks.filter(({ startsAt }) => startsAt >= lo && startsAt < hi).length;
    const step = SLOT_STEP_MINUTES * MINUTE_MS;
    const tasks = placeTasks({
      zone,
      days,
      dayEnds,
      availability,
      weeklyMinutes: weeklyMinutesOf(plan),
      context,
      notBefore: Math.ceil((nowMs + 1) / step) * step,
      capacity: MAX_TASKS - inRange,
    });
    if (preview) {
      const suggested = await repository.describeSuggestedTasks(tasks);
      await client.query('ROLLBACK TO SAVEPOINT preview_schedule');
      return suggested;
    }
    if (tasks.length) {
      let result;
      try {
        result = await repository.generateTasks({
          userId: user.id,
          courseId,
          planId: plan.id,
          expectedVersion,
          tasks,
          reminderLeadMinutes: REMINDER_LEAD_MINUTES,
        });
      } catch (error) {
        if (error?.code === '23505') throw activePlanExists();
        throw error;
      }
      if (result.conflict) throw conflictError(result, planPaused);
    }
    return repository.listTasks({ userId: user.id, courseId, planId: plan.id, lo, hi, limit: MAX_TASKS });
  }, pool);
}

// Refresh active plans at the start of a new local calendar period without requiring the app
// to generate a schedule. Existing assignments and plan versions protect retries and concurrent edits.
export async function scheduleRecurringAssessments({ pool = getPool(), batchSize = 100 } = {}) {
  const repository = createRepository(pool);
  let afterId = null;
  let failed = 0;
  for (;;) {
    const plans = await repository.listRecurringPlans({ afterId, limit: batchSize });
    for (const plan of plans) {
      const from = zoneOf(plan.timezone).dateOf(plan.now.getTime());
      const last = addDays(nextPeriod(periodStart(from, plan.cycle), plan.cycle), -1);
      const to = last < plan.targetDate ? last : plan.targetDate;
      try {
        await generateTasks({
          user: { id: plan.userId },
          input: {
            params: { courseId: plan.courseId },
            body: { from, to, expectedVersion: plan.version },
          },
          pool,
          recurringPlanId: plan.id,
        });
      } catch (error) {
        // Concurrent edits will be picked up by the next run.
        if (error.status === 409 || error.status === 404 || error.status === 403) continue;
        failed++;
        logger.error('recurring_assessment_schedule_failed', { planId: plan.id, error: error?.code ?? error?.name });
      }
    }
    if (plans.length < batchSize) return { failed };
    afterId = plans.at(-1).id;
  }
}

// Liệt kê nhiệm vụ theo khoảng ngày.
// Gồm task mọi trạng thái của mọi kế hoạch của người dùng trong khóa; biên ngày theo timezone của
// kế hoạch hiện hành. Chưa có kế hoạch thì trả mảng rỗng.
export async function listTasks({ user, input, pool } = {}) {
  const { courseId, from, to } = input.query;
  checkRange(from, to, 'query');

  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    const { plan } = await loadPlan({ userId: user.id, courseId, lock: true }, client);
    if (!plan) return [];
    const zone = zoneOf(validTimezone(plan.timezone) ? plan.timezone : DEFAULT_TIMEZONE);
    const tasks = await repository.listTasks({
      userId: user.id,
      courseId,
      lo: new Date(zone.instant(from)),
      hi: new Date(zone.instant(addDays(to, 1))),
      limit: MAX_TASKS + 1,
    });
    if (tasks.length > MAX_TASKS) {
      throw validationError(`More than ${MAX_TASKS} tasks in this range. Request a shorter range.`);
    }
    return tasks;
  }, pool);
}

// Order of the checks on a task that is about to move; also names why a guarded UPDATE matched no row.
function assertMovable(task, expectedVersion) {
  if (!task) throw notFound('Task was not found.');
  if (task.planStatus === 'paused') throw planPaused();
  if (task.planStatus !== 'active') throw conflict('Only tasks of an active study plan can be moved.');
  if (task.status !== 'scheduled') throw conflict('Only a scheduled task can be moved.');
  if (task.kind === 'assessment') {
    throw conflict('Assessment tasks follow their assignment window.');
  }
  if (task.scheduleVersion !== expectedVersion) throw taskVersionConflict();
}

// Dời nhiệm vụ và cập nhật schedule version.
// expectedVersion so với scheduleVersion mà PlanTask công bố. Khoảng mới phải ở tương lai, dài từ
// estimated_minutes tới estimated_minutes + một bước lưới (ngân sách tuần chỉ tính estimated_minutes,
// nên task không được chiếm chỗ lâu hơn), tối đa 180 phút, bắt đầu không sau target_date, nằm trọn
// một khung rảnh của ngày bắt đầu (timezone kế hoạch), không làm tuần đích vượt weeklyMinutes và không
// đè task scheduled của kế hoạch active khác của người dùng.
export async function rescheduleTask({ user, input, pool } = {}) {
  const { taskId } = input.params;
  const { startsAt, endsAt, expectedVersion } = input.body;
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  if (Number.isNaN(start)) throw invalidField('body.startsAt', 'Expected a date-time with a time zone offset');
  if (Number.isNaN(end)) throw invalidField('body.endsAt', 'Expected a date-time with a time zone offset');
  if (!(end > start)) throw invalidField('body.endsAt', 'Must be later than startsAt');
  if (end - start > MAX_TASK_MINUTES * MINUTE_MS)
    throw invalidField('body.endsAt', `A task lasts at most ${MAX_TASK_MINUTES} minutes`);
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    let task = await repository.findTask({ userId: user.id, taskId, lock: true });
    if (!task) throw notFound('Task was not found.');
    const { now } = await loadPlan({ userId: user.id, courseId: task.courseId }, client);
    task = await repository.findTask({ userId: user.id, taskId, lock: true });
    assertMovable(task, expectedVersion);
    if (end - start < task.estimatedMinutes * MINUTE_MS) {
      throw invalidField('body.endsAt', `This task needs at least ${task.estimatedMinutes} minutes`);
    }
    if (end - start > (task.estimatedMinutes + SLOT_STEP_MINUTES) * MINUTE_MS) {
      throw invalidField(
        'body.endsAt',
        `This task lasts ${task.estimatedMinutes} minutes; end it at most ${SLOT_STEP_MINUTES} minutes later`,
      );
    }
    if (start <= now.getTime()) throw invalidField('body.startsAt', 'Must be in the future');
    const availability = requireSchedulable(task);
    const zone = zoneOf(task.timezone);
    const date = zone.dateOf(start);
    assertWithinHorizon(date, 'body.startsAt', task.timezone, now);
    assertWithinHorizon(zone.dateOf(end), 'body.endsAt', task.timezone, now);
    if (date > task.targetDate) throw invalidField('body.startsAt', 'Must not be after the plan target date');
    if (!windowsOn(zone, availability, date).some(([from, to]) => start >= from && end <= to)) {
      throw invalidField('body.startsAt', 'The task must fit inside one availability window of the plan');
    }
    // Moving inside its week keeps the weekly total; moving to another week must fit its goal.
    const week = mondayOf(date);
    if (week !== mondayOf(zone.dateOf(task.startsAt.getTime()))) {
      const used = await repository.plannedMinutes({
        userId: user.id,
        planId: task.planId,
        excludeTaskId: taskId,
        lo: new Date(zone.instant(week)),
        hi: new Date(zone.instant(addDays(week, 7))),
      });
      if (used + task.estimatedMinutes > weeklyMinutesOf(task)) {
        throw conflict('That week has no room left in the weekly goal.');
      }
    }
    const range = { startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
    if (await repository.findOverlap({ userId: user.id, ...range, excludeTaskId: taskId })) throw scheduleConflict();
    const moved = await repository.rescheduleTask({
      userId: user.id,
      taskId,
      expectedVersion,
      ...range,
      reminderLeadMinutes: REMINDER_LEAD_MINUTES,
    });
    if (!moved.task) {
      assertMovable(moved.current, expectedVersion);
      throw taskVersionConflict();
    }
    return moved.task;
  }, pool);
}

// Tạm dừng kế hoạch và hủy nhắc liên quan. Gọi lại khi đã tạm dừng trả hiện trạng, không ghi lặp.
// Task của kế hoạch tạm dừng không giữ chỗ: generate/reschedule của khóa khác được dùng giờ đó.
// Chỉ kế hoạch active được tạm dừng; draft trả PLAN_NOT_ACTIVE, completed/cancelled trả PLAN_CLOSED.
export async function pausePlan({ user, input, pool } = {}) {
  const { courseId } = input.params;
  const notActive = () => conflict('Only an active study plan can be paused.');
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    const { plan } = await requirePlan({ userId: user.id, courseId, lock: true }, client);
    if (plan.status === 'paused') return toStudyPlan(plan);
    assertOpen(plan);
    if (plan.status !== 'active') throw notActive();
    const paused = await repository.pausePlan({
      userId: user.id,
      courseId,
      planId: plan.id,
      expectedVersion: plan.version,
    });
    if (paused.conflict) throw conflictError(paused, notActive);
    return toStudyPlan(paused.plan);
  }, pool);
}

// Tiếp tục kế hoạch và lập lại lịch phù hợp. Gọi lại khi đang active trả hiện trạng.
// Cần mục tiêu, timezone, khung rảnh và target_date chưa qua. Task tương lai giữ giờ, nhận
// schedule_version và nhắc học mới; draft trả PLAN_NOT_PAUSED, completed/cancelled không hồi sinh.
// Task tương lai đã bị task của kế hoạch active khác chiếm giờ trong lúc tạm dừng thì bị hủy; bài
// học của nó không còn tính là đã xếp nên generate sau sẽ xếp lại.
// TODO: Chưa có chính sách xếp lại task tương lai không còn nằm trong khung rảnh đã đổi lúc tạm dừng;
// hiện giữ nguyên giờ, người học dời từng task hoặc generate cho ngày còn trống.
export async function resumePlan({ user, input, pool } = {}) {
  const { courseId } = input.params;
  const notPaused = () => conflict('Only a paused study plan can be resumed. Generate tasks to start a draft plan.');
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    const { plan, now } = await requirePlan({ userId: user.id, courseId, lock: true }, client);
    if (plan.status === 'active') return toStudyPlan(plan);
    assertOpen(plan);
    if (plan.status !== 'paused') throw notPaused();
    requireSchedulable(plan, now);
    let resumed;
    try {
      resumed = await repository.resumePlan({
        userId: user.id,
        courseId,
        planId: plan.id,
        expectedVersion: plan.version,
        reminderLeadMinutes: REMINDER_LEAD_MINUTES,
      });
    } catch (error) {
      if (error?.code === '23505') throw activePlanExists();
      throw error;
    }
    if (resumed.conflict) throw conflictError(resumed, notPaused);
    return toStudyPlan(resumed.plan);
  }, pool);
}

// planId protects a retry from closing a replacement plan whose version has reset to 1.
async function closeStudyPlan({ user, input }, status) {
  const { courseId } = input.params;
  const { planId, expectedVersion } = input.body;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    const { plan } = await requirePlan({ userId: user.id, courseId, lock: true }, client);
    if (plan.id !== planId) throw versionConflict();
    if (plan.status === status && [plan.version, plan.version - 1].includes(expectedVersion)) return toStudyPlan(plan);
    assertOpen(plan);
    assertVersion(plan, expectedVersion);
    const closed = await repository.closePlan({ userId: user.id, courseId, planId, expectedVersion, status });
    if (!closed) throw conflict('Resolve every scheduled or missed task before completing an active or paused plan.');
    return toStudyPlan(closed);
  });
}

export const cancelPlan = (context) => closeStudyPlan(context, 'cancelled');
export const completePlan = (context) => closeStudyPlan(context, 'completed');

// Only an empty draft can be physically deleted; tasks and their learning/notification history remain intact.
export async function deletePlan({ user, input } = {}) {
  const { courseId } = input.params;
  const { planId, expectedVersion } = input.body;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    const { plan } = await requirePlan({ userId: user.id, courseId, lock: true }, client);
    if (plan.id !== planId) throw versionConflict();
    assertVersion(plan, expectedVersion);
    if (!(await repository.deleteDraftPlan({ userId: user.id, courseId, planId, expectedVersion }))) {
      throw conflict('Only an empty draft plan can be deleted. Cancel plans with task history instead.');
    }
    return { success: true };
  });
}

async function changeTaskStatus({ user, input }, status) {
  const { taskId } = input.params;
  const { expectedVersion } = input.body;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await repository.lockOwner({ userId: user.id });
    let task = await repository.findTask({ userId: user.id, taskId, lock: true });
    if (!task) throw notFound('Task was not found.');
    await loadPlan({ userId: user.id, courseId: task.courseId }, client);
    task = await repository.findTask({ userId: user.id, taskId, lock: true });
    if (task.status === status && [task.scheduleVersion, task.scheduleVersion - 1].includes(expectedVersion)) {
      return repository.getTask({ userId: user.id, taskId });
    }
    if (!['active', 'paused'].includes(task.planStatus)) throw planClosed();
    if (!['scheduled', 'missed'].includes(task.status))
      throw conflict('Only scheduled or missed tasks can be skipped or cancelled.');
    if (task.kind === 'assessment') throw conflict('Assessment tasks follow their assignment window.');
    if (task.scheduleVersion !== expectedVersion) throw taskVersionConflict();
    const changed = await repository.setTaskStatus({ userId: user.id, taskId, expectedVersion, status });
    if (!changed) throw taskVersionConflict();
    return changed;
  });
}

export const skipTask = (context) => changeTaskStatus(context, 'skipped');
export const cancelTask = (context) => changeTaskStatus(context, 'cancelled');
