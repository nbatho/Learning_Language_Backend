import { notFound, validationError } from '../../shared/errors/app-error.js';
import { withTransaction } from '../../database/transaction.js';
import * as repository from './courses.repository.js';

// Ngôn ngữ, chương trình, khóa học, mô-đun và enrollment.
// Liệt kê ngôn ngữ đang hỗ trợ.
export async function listLanguages({ user, input } = {}) {
  return repository.listLanguages();
}

// Liệt kê khóa học theo ngôn ngữ và trạng thái.
export async function listCourses({ user, input } = {}) {
  const { languageCode, limit = 20, cursor } = input.query;
  if (cursor && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
    throw validationError('Cursor must be a valid UUID.');
  }
  const rows = await repository.listCourses({ languageCode, cursor, limit: limit + 1 });
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

// Lấy chi tiết khóa học và chương trình hiện hành.
export async function getCourse({ user, input } = {}) {
  const course = await repository.getCourse({ courseId: input.params.courseId });
  if (!course) throw notFound('Published course was not found.');
  return course;
}

// Liệt kê mô-đun của khóa học.
export async function listUnits({ user, input } = {}) {
  const { courseId } = input.params;
  const course = await repository.getCourse({ courseId });
  if (!course) throw notFound('Published course was not found.');
  return repository.listUnits({ courseId });
}

// Ghi danh người dùng vào khóa học.
export async function enrollCourse({ user, input } = {}) {
  return withTransaction(async (client) => {
    const { courseId } = input.params;
    const course = await repository.getCourse({ courseId, lockForEnrollment: true }, client);
    if (!course) throw notFound('Published course was not found.');
    return repository.enrollCourse({ courseId, userId: user.id }, client);
  });
}

// Liệt kê khóa học người dùng đã ghi danh.
export async function listEnrollments({ user, input } = {}) {
  return repository.listEnrollments({ userId: user.id });
}
