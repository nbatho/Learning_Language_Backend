import { AppError } from '../../shared/errors/app-error.js';
import { withTransaction } from '../../database/transaction.js';
import { createRepository } from './courses.repository.js';

// Ngôn ngữ, chương trình, khóa học, mô-đun và enrollment.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê ngôn ngữ đang hỗ trợ.
export async function listLanguages({ user, input } = {}) {
  return createRepository().listLanguages();
}

// Liệt kê khóa học theo ngôn ngữ và trạng thái.
export async function listCourses({ user, input } = {}) {
  const { languageCode, limit = 20, cursor } = input.query;
  if (cursor && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Cursor must be a valid UUID.');
  }
  const rows = await createRepository().listCourses({ languageCode, cursor, limit: limit + 1 });
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}

// Lấy chi tiết khóa học và chương trình hiện hành.
export async function getCourse({ user, input } = {}) {
  const course = await createRepository().getCourse({ courseId: input.params.courseId });
  if (!course) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
  return course;
}

// Liệt kê mô-đun của khóa học.
export async function listUnits({ user, input } = {}) {
  const repository = createRepository();
  const { courseId } = input.params;
  const course = await repository.getCourse({ courseId });
  if (!course) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
  return repository.listUnits({ courseId });
}

// Ghi danh người dùng vào khóa học.
export async function enrollCourse({ user, input } = {}) {
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const { courseId } = input.params;
    const course = await repository.getCourse({ courseId, lockForEnrollment: true });
    if (!course) throw new AppError(404, 'COURSE_NOT_FOUND', 'Published course was not found.');
    return repository.enrollCourse({ courseId, userId: user.id });
  });
}

// Liệt kê khóa học người dùng đã ghi danh.
export async function listEnrollments({ user, input } = {}) {
  return createRepository().listEnrollments({ userId: user.id });
}
