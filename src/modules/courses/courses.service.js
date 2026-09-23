import { notImplemented } from '../../shared/errors/app-error.js';

// Ngôn ngữ, chương trình, khóa học, mô-đun và enrollment.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('courses');
}
