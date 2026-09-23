import { notImplemented } from '../../shared/errors/app-error.js';

// Nội dung bài học, học liệu nghe/đọc, điều kiện mở bài và revision.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('lessons');
}
