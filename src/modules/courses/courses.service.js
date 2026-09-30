import { notImplemented } from '../../shared/errors/app-error.js';

// Ngôn ngữ, chương trình, khóa học, mô-đun và enrollment.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê ngôn ngữ đang hỗ trợ.
export async function listLanguages({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('courses.listLanguages');
}

// Liệt kê khóa học theo ngôn ngữ và trạng thái.
export async function listCourses({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('courses.listCourses');
}

// Lấy chi tiết khóa học và chương trình hiện hành.
export async function getCourse({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('courses.getCourse');
}

// Liệt kê mô-đun của khóa học.
export async function listUnits({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('courses.listUnits');
}

// Ghi danh người dùng vào khóa học.
export async function enrollCourse({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('courses.enrollCourse');
}

// Liệt kê khóa học người dùng đã ghi danh.
export async function listEnrollments({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  notImplemented('courses.listEnrollments');
}
