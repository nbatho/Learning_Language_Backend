import {
  array,
  date,
  dateTime,
  del,
  confirmation,
  get,
  integer,
  number,
  nullable,
  object,
  optional,
  post,
  put,
  ref,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

const scheduleWindow = object({
  weekday: { ...integer(1, 7), description: 'ISO weekday: 1 = Monday … 7 = Sunday.' },
  start: { ...str(5), pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$', description: 'Local time HH:mm, 00:00–23:59.' },
  end: {
    ...str(5),
    pattern: '^(?:(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00)$',
    description: 'Local time HH:mm after start; 24:00 means midnight.',
  },
});
const plannerDate = {
  ...date,
  pattern: '^(?:19[7-9][0-9]|20[0-9]{2})-[0-9]{2}-[0-9]{2}$',
  description:
    'Supported dates: 1970-01-01 through 2099-12-31. Scheduling and target dates must be within 365 days of today in the plan time zone.',
};
const assessmentCycle = values('weekly', 'monthly', 'none');
const generationRequest = object({ from: plannerDate, to: plannerDate, expectedVersion: integer() });

export const schemas = {
  StudyPlan: object({
    id: uuid,
    courseId: uuid,
    status: values('draft', 'active', 'paused', 'completed', 'cancelled'),
    timezone: str(100),
    weeklyMinutes: integer(),
    assessmentCycle: optional(assessmentCycle),
    targetDate: date,
    progress: object({
      totalTasks: integer(),
      completedTasks: integer(),
      scheduledTasks: integer(),
      missedTasks: integer(),
      skippedTasks: integer(),
      percent: number(),
    }),
    availability: array(scheduleWindow),
    version: integer(),
  }),
  PlanTask: object({
    id: uuid,
    planId: uuid,
    kind: values('lesson', 'review', 'assessment', 'pronunciation'),
    lessonId: nullable(uuid),
    // What an assessment or pronunciation task opens (§12); null for other kinds.
    assessmentId: nullable(uuid),
    pronunciationTaskId: nullable(uuid),
    estimatedMinutes: integer(1, 180),
    title: str(200),
    startsAt: dateTime,
    endsAt: dateTime,
    status: values('scheduled', 'completed', 'missed', 'skipped', 'cancelled'),
    scheduleVersion: integer(),
  }),
  SuggestedPlanTask: object({
    kind: values('lesson', 'review', 'assessment', 'pronunciation'),
    title: str(200),
    estimatedMinutes: integer(1, 180),
    startsAt: dateTime,
  }),
};

export const routes = [
  get('/tasks', 'listTasks', 'Lịch nhiệm vụ', {
    description:
      'from/to là ngày địa phương theo timezone kế hoạch, gồm cả hai đầu; task thuộc ngày nó bắt đầu. Tối đa 31 ngày mỗi lần; khoảng có hơn 100 task trả 422.',
    query: object({ courseId: uuid, from: plannerDate, to: plannerDate }),
    data: array(ref('PlanTask')),
  }),
  get('/plans/:courseId', 'getPlan', 'Kế hoạch học', { data: ref('StudyPlan') }),
  put('/plans/:courseId/goals', 'saveGoals', 'Lưu mục tiêu', {
    description:
      'Chưa có kế hoạch mở: tạo bản nháp, bắt buộc targetDate. Đã có: bắt buộc expectedVersion. Đổi mục tiêu không sửa task đã xếp; mục tiêu mới áp dụng cho các lần generate/reschedule sau. Task nằm sau targetDate mới hoặc vượt weeklyMinutes mới vẫn giữ nguyên; có thể skip/cancel hoặc dời về trước targetDate.',
    body: object({
      weeklyMinutes: integer(1, 10080),
      assessmentCycle: optional(assessmentCycle),
      targetDate: optional(plannerDate),
      expectedVersion: optional(integer()),
    }),
    data: ref('StudyPlan'),
  }),
  put('/plans/:courseId/availability', 'updateAvailability', 'Cập nhật khung rảnh', {
    description:
      'timezone là tên IANA (ví dụ Asia/Ho_Chi_Minh; không nhận offset như +07:00). Tối đa 50 khung; các khung cùng thứ không được chồng nhau, chạm nhau thì được. windows = [] xóa mọi khung rảnh.',
    body: object({ timezone: str(100), windows: array(scheduleWindow, 50), expectedVersion: integer() }),
    data: ref('StudyPlan'),
  }),
  post('/plans/:courseId/tasks/preview', 'previewTasks', 'Xem trước lịch đề xuất', {
    description: 'Tính nhiệm vụ có thể thêm mà không ghi nhiệm vụ hoặc kích hoạt kế hoạch.',
    body: generationRequest,
    data: array(ref('SuggestedPlanTask')),
  }),
  post('/plans/:courseId/tasks/generate', 'generateTasks', 'Lập lịch nhiệm vụ', {
    description:
      'Xếp trong [from, min(to, targetDate)]: tối đa 31 ngày, from không trước hôm nay, không quá 365 ngày tới; tối đa 100 task trong khoảng. Không xếp chồng task scheduled của kế hoạch active ở mọi khóa và không vượt weeklyMinutes của từng tuần ISO.',
    body: generationRequest,
    data: array(ref('PlanTask')),
  }),
  post('/tasks/:taskId/reschedule', 'rescheduleTask', 'Dời nhiệm vụ', {
    description:
      'startsAt/endsAt bắt buộc có offset (Z hoặc +07:00). Thời lượng từ estimatedMinutes đến estimatedMinutes + 5 phút (tối đa 180), bắt đầu ở tương lai và không sau targetDate, nằm trọn trong một khung rảnh của ngày bắt đầu, không chồng task scheduled của kế hoạch active khác. Dời sang tuần khác thì tuần đích phải còn ngân sách weeklyMinutes.',
    body: object({
      startsAt: {
        ...dateTime,
        description:
          'Future instant within 365 days of today in the plan time zone; supported local dates: 1970-01-01 through 2099-12-31.',
      },
      endsAt: {
        ...dateTime,
        description: 'Must end on a supported local date within the same 365-day scheduling horizon.',
      },
      expectedVersion: integer(),
    }),
    data: ref('PlanTask'),
  }),
  post('/plans/:courseId/pause', 'pausePlan', 'Tạm dừng kế hoạch', {
    description:
      'Hủy nhắc chưa gửi và tăng scheduleVersion của task scheduled (tải lại task trước khi dời). Khi tạm dừng, task của kế hoạch không giữ chỗ trong lịch: khóa khác được xếp hoặc dời vào giờ đó.',
    data: ref('StudyPlan'),
  }),
  post('/plans/:courseId/resume', 'resumePlan', 'Tiếp tục kế hoạch', {
    description:
      'Task tương lai giữ giờ, nhận scheduleVersion và nhắc mới. Task tương lai bị chồng với task scheduled đã xếp ở kế hoạch active khác trong lúc tạm dừng sẽ bị hủy (cancelled); bài học của task đó được xếp lại ở lần generate sau.',
    data: ref('StudyPlan'),
  }),
  post('/plans/:courseId/cancel', 'cancelPlan', 'Hủy kế hoạch và các task còn lịch; giữ lịch sử', {
    body: object({ planId: uuid, expectedVersion: integer(1) }),
    data: ref('StudyPlan'),
  }),
  post('/plans/:courseId/complete', 'completePlan', 'Hoàn thành kế hoạch khi không còn task scheduled/missed', {
    body: object({ planId: uuid, expectedVersion: integer(1) }),
    data: ref('StudyPlan'),
  }),
  del('/plans/:courseId', 'deletePlan', 'Xóa kế hoạch nháp chưa có task; kế hoạch có lịch sử cần hủy', {
    body: object({ planId: uuid, expectedVersion: integer(1) }),
    data: confirmation,
  }),
  post('/tasks/:taskId/skip', 'skipTask', 'Bỏ qua task scheduled/missed; không đổi kết quả bài học', {
    body: object({ expectedVersion: integer(1) }),
    data: ref('PlanTask'),
  }),
  post('/tasks/:taskId/cancel', 'cancelTask', 'Hủy task scheduled/missed; giải phóng lịch và nhắc học', {
    body: object({ expectedVersion: integer(1) }),
    data: ref('PlanTask'),
  }),
];
