import { notImplemented } from '../../shared/errors/app-error.js';

// Tùy chọn, token thiết bị, outbox nhắc học, quiet hours, chống trùng và hủy nhắc.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
export async function execute({ user, input } = {}) {
  notImplemented('notifications');
}
