import { withTransaction } from '../../database/transaction.js';
import { conflict, forbidden, notFound, validationError } from '../../shared/errors/app-error.js';
import * as repository from './users.repository.js';
import { deleteAccount as deleteAuthAccount } from '../auth/auth.service.js';

// Hồ sơ, tùy chọn cá nhân và vai trò. Luôn lấy userId từ token đã xác minh.

const userNotFound = () => notFound('Active user was not found.');

// Dùng cho module khác (auth) khi cần đọc hồ sơ trong transaction của họ; trả undefined nếu không có.
export function findProfile({ userId, db }) {
  return repository.getProfile({ userId }, db);
}

// Lấy hồ sơ của người dùng đã xác thực.
export async function getProfile({ user }) {
  const profile = await repository.getProfile({ userId: user.id });
  if (!profile) throw userNotFound();
  return profile;
}

// Cập nhật thông tin hồ sơ được phép sửa.
export async function updateProfile({ user, input }) {
  const changes = { ...input.body };
  if (!Object.keys(changes).length) throw validationError('Provide at least one profile field.');
  if (changes.displayName !== undefined) {
    changes.displayName = changes.displayName.trim();
    if (!changes.displayName) throw validationError('Display name must not be blank.');
  }
  if (changes.timezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: changes.timezone });
    } catch {
      throw validationError('Timezone must be a valid IANA timezone.');
    }
  }
  return withTransaction(async (client) => {
    const profile = await repository.getProfile({ userId: user.id }, client);
    if (!profile) throw userNotFound();
    return repository.updateProfile({ ...changes, userId: user.id }, client);
  });
}

// Cập nhật tùy chọn cá nhân.
export async function updatePreferences({ user, input }) {
  return updateProfile({ user, input });
}

// Liệt kê vai trò theo quyền quản trị.
export async function listRoles({ user, input }) {
  await requireAdmin(user);
  const profile = await repository.getProfile({ userId: input.query.userId });
  if (!profile) throw userNotFound();
  return repository.listRoles({ userId: input.query.userId });
}

// Gán vai trò và ghi nhật ký kiểm toán.
export async function assignRole({ user, input }) {
  const { userId, role } = input.body;
  return withTransaction(async (client) => {
    await requireAdmin(user, client);
    const profile = await repository.getProfile({ userId }, client);
    if (!profile) throw userNotFound();
    const changed = await repository.assignRole({ userId, role }, client);
    if (changed) await repository.auditRole({ actorId: user.id, userId, role, action: 'user.role_assigned' }, client);
    return { success: true };
  });
}

// Thu hồi vai trò và ghi nhật ký kiểm toán.
export async function revokeRole({ user, input }) {
  const { userId } = input.query;
  const { role } = input.params;
  return withTransaction(async (client) => {
    await requireAdmin(user, client);
    const profile = await repository.getProfile({ userId }, client);
    if (!profile) throw userNotFound();
    if (userId === user.id && role === 'content_admin') {
      throw conflict('You cannot revoke your own content admin role.');
    }
    const changed = await repository.revokeRole({ userId, role }, client);
    if (changed) await repository.auditRole({ actorId: user.id, userId, role, action: 'user.role_revoked' }, client);
    return { success: true };
  });
}

// Re-check the role in the database: the token may predate a revocation.
async function requireAdmin(user, db) {
  const actor = await repository.getProfile({ userId: user.id }, db);
  if (!actor) throw userNotFound();
  if (!actor.roles.includes('content_admin')) throw forbidden('Content admin role is required.');
}

// Xóa tài khoản của chính người dùng. Xác nhận lại danh tính và xóa phương thức đăng nhập thuộc module auth.
export function deleteAccount({ user, input }) {
  return deleteAuthAccount({ user, input });
}
