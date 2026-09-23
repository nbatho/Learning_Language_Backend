import { notImplemented } from '../../shared/errors/app-error.js';

// Mẫu chữ Hán, thứ tự nét, liên kết chữ–từ–bài tập và lượt luyện; kiểm tra feature của khóa.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('handwriting');
}
