import { notImplemented } from '../../shared/errors/app-error.js';

// Hồ sơ, tùy chọn cá nhân và vai trò. Luôn lấy userId từ token đã xác minh.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Lấy hồ sơ của người dùng đã xác thực.
export async function getProfile({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./users.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const profile = await createRepository().getProfile({ userId: user.id });
  if (!profile) throw new AppError(404, 'USER_NOT_FOUND', 'Active user was not found.');
  return profile;
}

// Cập nhật thông tin hồ sơ được phép sửa.
export async function updateProfile({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./users.repository.js');
  const { withTransaction } = await import('../../database/transaction.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const changes = { ...input.body };
  if (!Object.keys(changes).length) throw new AppError(422, 'VALIDATION_ERROR', 'Provide at least one profile field.');
  if (changes.displayName !== undefined) {
    changes.displayName = changes.displayName.trim();
    if (!changes.displayName) throw new AppError(422, 'VALIDATION_ERROR', 'Display name must not be blank.');
  }
  if (changes.timezone !== undefined) {
    try { new Intl.DateTimeFormat('en', { timeZone: changes.timezone }); }
    catch { throw new AppError(422, 'VALIDATION_ERROR', 'Timezone must be a valid IANA timezone.'); }
  }
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const profile = await repository.getProfile({ userId: user.id });
    if (!profile) throw new AppError(404, 'USER_NOT_FOUND', 'Active user was not found.');
    return repository.updateProfile({ ...changes, userId: user.id });
  });
}

// Cập nhật tùy chọn cá nhân.
export async function updatePreferences({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  return updateProfile({ user, input });
}

// Liệt kê vai trò theo quyền quản trị.
export async function listRoles({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./users.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const repository = createRepository();
  const actor = await repository.getProfile({ userId: user.id });
  if (!actor) throw new AppError(404, 'USER_NOT_FOUND', 'Active user was not found.');
  if (!actor.roles.includes('content_admin')) throw new AppError(403, 'FORBIDDEN', 'Content admin role is required.');
  const profile = await repository.getProfile({ userId: input.query.userId });
  if (!profile) throw new AppError(404, 'USER_NOT_FOUND', 'Active user was not found.');
  return repository.listRoles({ userId: input.query.userId });
}

// Gán vai trò và ghi nhật ký kiểm toán.
export async function assignRole({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./users.repository.js');
  const { withTransaction } = await import('../../database/transaction.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { userId, role } = input.body;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const actor = await repository.getProfile({ userId: user.id });
    if (!actor) throw new AppError(404, 'USER_NOT_FOUND', 'Active user was not found.');
    if (!actor.roles.includes('content_admin')) throw new AppError(403, 'FORBIDDEN', 'Content admin role is required.');
    const profile = await repository.getProfile({ userId });
    if (!profile) throw new AppError(404, 'USER_NOT_FOUND', 'Active user was not found.');
    const changed = await repository.assignRole({ userId, role });
    if (changed) await repository.auditRole({ actorId: user.id, userId, role, action: 'user.role_assigned' });
    return { success: true };
  });
}

// Thu hồi vai trò và ghi nhật ký kiểm toán.
export async function revokeRole({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { createRepository } = await import('./users.repository.js');
  const { withTransaction } = await import('../../database/transaction.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { userId } = input.query;
  const { role } = input.params;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const actor = await repository.getProfile({ userId: user.id });
    if (!actor) throw new AppError(404, 'USER_NOT_FOUND', 'Active user was not found.');
    if (!actor.roles.includes('content_admin')) throw new AppError(403, 'FORBIDDEN', 'Content admin role is required.');
    const profile = await repository.getProfile({ userId });
    if (!profile) throw new AppError(404, 'USER_NOT_FOUND', 'Active user was not found.');
    if (userId === user.id && role === 'content_admin') {
      throw new AppError(409, 'SELF_ROLE_REVOCATION', 'You cannot revoke your own content admin role.');
    }
    const changed = await repository.revokeRole({ userId, role });
    if (changed) await repository.auditRole({ actorId: user.id, userId, role, action: 'user.role_revoked' });
    return { success: true };
  });
}
