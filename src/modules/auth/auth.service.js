import { notImplemented } from '../../shared/errors/app-error.js';

// Đăng ký, OTP, đăng nhập, refresh token, đăng xuất, khôi phục mật khẩu.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Tạo tài khoản qua auth provider và hồ sơ ứng dụng.
export async function register({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { getAuthContext, requireJwtConfig, normalizeEmail, hashPassword, transaction, storeEmailCode, conflict } = await import('../../shared/auth.js');
  const { config, mailer } = getAuthContext();
  const { createRepository } = await import('./auth.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  requireJwtConfig(config);
  mailer.requireConfigured();
  const { password } = input.body;
  const email = normalizeEmail(input.body.email);
  const displayName = input.body.displayName.trim();
  if (!displayName) throw new AppError(422, 'VALIDATION_ERROR', 'Display name must not be blank.');
  const passwordHash = await hashPassword(password);
  let account;
  try {
    account = await transaction(async (client) => {
      const repository = createRepository(client);
      const profile = await repository.createUserProfile({ email, displayName });
      await repository.createCredentials({ userId: profile.id, passwordHash });
      const code = await storeEmailCode(repository, profile.id);
      return { id: profile.id, code };
    });
  } catch (error) {
    if (error.code === '23505') throw conflict();
    throw error;
  }
  await mailer.sendVerification({ email, code: account.code });
  return { id: account.id, status: 'pending_verification' };
}

// Xác minh OTP với auth provider.
export async function verifyOtp({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { getAuthContext, requireJwtConfig, normalizeEmail, transaction, challengeHash } = await import('../../shared/auth.js');
  const { config } = getAuthContext();
  const { createRepository } = await import('./auth.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  const { timingSafeEqual } = await import('node:crypto');
  requireJwtConfig(config);
  const valid = await transaction(async (client) => {
    const repository = createRepository(client);
    const challenge = await repository.findEmailChallenge({ email: normalizeEmail(input.body.email) });
    if (!challenge) return false;
    const hash = challengeHash(`${challenge.userId}:${input.body.code}`);
    if (!timingSafeEqual(Buffer.from(hash), Buffer.from(challenge.secretHash))) {
      await repository.failEmailChallenge({ userId: challenge.userId });
      return false;
    }
    await repository.completeEmailVerification({ userId: challenge.userId });
    return true;
  });
  if (!valid) throw new AppError(401, 'INVALID_OTP', 'Verification code is invalid, expired or exhausted.');
  return { success: true };
}

// Xác thực thông tin đăng nhập và cấp phiên.
export async function login({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { getAuthContext, requireJwtConfig, normalizeEmail, hashPassword, verifyPassword, transaction, invalidCredentials, issueSession } = await import('../../shared/auth.js');
  const { config } = getAuthContext();
  const { createRepository } = await import('./auth.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  requireJwtConfig(config);
  return transaction(async (client) => {
    const account = await createRepository(client).findLocalUser({ email: normalizeEmail(input.body.email), lock: true });
    const valid = await verifyPassword(input.body.password, account?.passwordHash);
    if (!valid || !account || account.status !== 'active') throw invalidCredentials();
    if (!account.emailVerifiedAt) throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email before signing in.');
    if (account.passwordHash.startsWith('scrypt:') && Buffer.byteLength(input.body.password, 'utf8') <= 72) {
      await createRepository(client).upgradePasswordHash({ userId: account.id,
        passwordHash: await hashPassword(input.body.password) });
    }
    return issueSession(client, account.id);
  });
}

// Làm mới phiên bằng refresh token hợp lệ.
export async function refreshToken({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { getAuthContext, requireJwtConfig, transaction, createRefreshToken, hashRefreshToken, signAccessToken } = await import('../../shared/auth.js');
  const { config } = getAuthContext();
  const { createRepository } = await import('./auth.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  requireJwtConfig(config);
  const result = await transaction(async (client) => {
    const repository = createRepository(client);
    const oldRefreshHash = hashRefreshToken(input.body.refreshToken);
    const session = await repository.findRefreshSession({ refreshHash: oldRefreshHash });
    if (!session) {
      await repository.revokeReplayedRefreshToken({ refreshHash: oldRefreshHash });
      return undefined;
    }
    const refreshToken = createRefreshToken();
    await repository.rotateRefreshToken({ sessionId: session.id, oldRefreshHash, refreshHash: hashRefreshToken(refreshToken) });
    return { ...await signAccessToken({ userId: session.userId, sessionId: session.id }, config), refreshToken };
  });
  // Revocations must commit even though the HTTP request receives an authentication error.
  if (!result) throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid, expired or already used.');
  return result;
}

// Thu hồi phiên và token thiết bị liên quan.
export async function logout({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { database } = await import('../../shared/auth.js');
  const { createRepository } = await import('./auth.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  if (!user.sessionId) throw new AppError(401, 'INVALID_TOKEN', 'A session access token is required.');
  await createRepository(database()).revokeSession({ sessionId: user.sessionId, userId: user.id });
  return { success: true };
}

// Gửi yêu cầu khôi phục mật khẩu.
export async function requestPasswordReset({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { getAuthContext, requireJwtConfig, normalizeEmail, transaction, challengeHash, createRefreshToken } = await import('../../shared/auth.js');
  const { config, mailer } = getAuthContext();
  const { createRepository } = await import('./auth.repository.js');
  requireJwtConfig(config);
  mailer.requireConfigured({ reset: true });
  const email = normalizeEmail(input.body.email);
  const token = await transaction(async (client) => {
    const repository = createRepository(client);
    const account = await repository.findLocalUser({ email, lock: true });
    if (!account || account.status !== 'active') return undefined;
    const value = createRefreshToken();
    await repository.storeChallenge({ userId: account.id, kind: 'password_reset',
      secretHash: challengeHash(value), expiresAt: new Date(Date.now() + 15 * 60 * 1000) });
    return value;
  });
  if (token) await mailer.sendPasswordReset({ email, token });
  return { success: true };
}

// Đặt lại mật khẩu bằng mã xác minh hợp lệ.
export async function resetPassword({ user, input } = {}) {
  // TODO: Kiểm tra quyền, dữ liệu và điều phối repository/transaction.
  const { getAuthContext, requireJwtConfig, hashPassword, transaction, challengeHash } = await import('../../shared/auth.js');
  const { config } = getAuthContext();
  const { createRepository } = await import('./auth.repository.js');
  const { AppError } = await import('../../shared/errors/app-error.js');
  requireJwtConfig(config);
  const passwordHash = await hashPassword(input.body.newPassword);
  await transaction(async (client) => {
    const repository = createRepository(client);
    const challenge = await repository.consumePasswordReset({ secretHash: challengeHash(input.body.token) });
    if (!challenge) throw new AppError(401, 'INVALID_RESET_TOKEN', 'Password reset token is invalid or expired.');
    await repository.updatePassword({ userId: challenge.userId, passwordHash });
  });
  return { success: true };
}
