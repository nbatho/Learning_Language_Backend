import {
  array,
  get,
  integer,
  object,
  optional,
  page,
  pageFields,
  post,
  ref,
  str,
  uuid,
} from '../../shared/contract.js';

const stimulus = object({ type: str(40), text: optional(str(50000)), mediaUrl: optional(str(2048)) });
const block = object({ type: str(40), text: str(10000) });

export const schemas = {
  Lesson: object({
    id: uuid,
    courseId: uuid,
    unitId: uuid,
    title: str(200),
    contentVersion: integer(1),
    status: str(40),
    content: optional(
      object({
        objective: optional(str(2000)),
        blocks: optional(array(block)),
        stimuli: optional(array(stimulus)),
      }),
    ),
  }),
};

export const routes = [
  get('/', 'listLessons', 'Danh sách bài học', {
    query: object({ courseId: uuid, unitId: optional(uuid), ...pageFields }),
    data: page(ref('Lesson')),
  }),
  get('/:lessonId', 'getLesson', 'Nội dung bài học', { data: ref('Lesson') }),
  get('/:lessonId/progress', 'getLessonProgress', 'Tiến độ bài học', { data: ref('LessonProgress') }),
  post('/:lessonId/publish', 'publishLesson', 'Phát hành bài học', {
    roles: ['content_admin'],
    body: object({ expectedVersion: integer(1) }),
    data: ref('Lesson'),
  }),
];
