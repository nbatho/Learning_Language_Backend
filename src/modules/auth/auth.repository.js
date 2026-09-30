import { getPool } from '../../database/pool.js';
import { notImplemented } from '../../shared/errors/app-error.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async findUserByIdentity(params = {}) {
      // TODO: Tìm user qua provider và subject đã xác minh; không lưu token.
      notImplemented('auth repository.findUserByIdentity');
    },

    async createUserProfile(params = {}) {
      // TODO: Tạo hồ sơ ứng dụng sau khi provider đã xác thực danh tính.
      notImplemented('auth repository.createUserProfile');
    },

    async linkIdentity(params = {}) {
      // TODO: Gắn danh tính provider với hồ sơ trong transaction.
      notImplemented('auth repository.linkIdentity');
    },

    async listUserRoles(params = {}) {
      // TODO: Đọc vai trò từ learning_user_roles.
      notImplemented('auth repository.listUserRoles');
    },
  };
}
