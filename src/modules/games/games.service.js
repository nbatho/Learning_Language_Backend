import { notImplemented } from '../../shared/errors/app-error.js';

// Phiên ghép từ/trắc nghiệm nhanh; server kiểm soát thời gian, đáp án và điểm.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('games');
}
