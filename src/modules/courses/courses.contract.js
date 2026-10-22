import {
  array,
  dateTime,
  get,
  integer,
  language,
  object,
  optional,
  page,
  pageFields,
  post,
  ref,
  str,
  uuid,
} from '../../shared/contract.js';
import { featureFlags } from '../features/features.contract.js';

export const schemas = {
  Language: object({ code: language, name: str(80), capabilities: featureFlags }),
  Course: object({
    id: uuid,
    languageCode: language,
    title: str(200),
    level: str(40),
    status: str(40),
    featureFlags,
  }),
  Unit: object({ id: uuid, courseId: uuid, title: str(200), order: integer() }),
};

export const routes = [
  get('/languages', 'listLanguages', 'Danh sách ngôn ngữ', { data: array(ref('Language')) }),
  get('/me/enrollments', 'listEnrollments', 'Khóa học đã ghi danh', { data: array(ref('Course')) }),
  get('/', 'listCourses', 'Danh sách khóa học', {
    query: object({ languageCode: optional(language), ...pageFields }),
    data: page(ref('Course')),
  }),
  get('/:courseId', 'getCourse', 'Chi tiết khóa học', { data: ref('Course') }),
  get('/:courseId/units', 'listUnits', 'Mô-đun trong khóa học', { data: array(ref('Unit')) }),
  post('/:courseId/enrollments', 'enrollCourse', 'Ghi danh khóa học', {
    data: object({ courseId: uuid, enrolledAt: dateTime, status: str(40) }),
  }),
];
