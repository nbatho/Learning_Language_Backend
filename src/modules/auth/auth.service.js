import { createHash, timingSafeEqual } from 'node:crypto';
import { withTransaction } from '../../database/transaction.js';
import { conflict, forbidden, notFound, unauthorized, validationError } from '../../shared/errors/app-error.js';
import { revokeSessionDevices, revokeUserDevices } from '../notifications/notifications.service.js';
import { findProfile } from '../users/users.service.js';
import * as repository from './auth.repository.js';
import {
  getAuthContext,
  requireJwtConfig,
  normalizeEmail,
  hashPassword,
  verifyPassword,
  invalidCredentials,
  identityConflict,
  issueSession,
  storeEmailCode,
  challengeHash,
  createRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from './auth.helpers.js';

// Đăng ký, OTP, đăng nhập (mật khẩu/Google), refresh token, đăng xuất, khôi phục mật khẩu.
// Cookie/redirect của Google OAuth nằm trong auth.controller.js.

// Tạo tài khoản qua auth provider và hồ sơ ứng dụng.
export async function register({ input }) {
  const { config, mailer } = getAuthContext();
  requireJwtConfig(config);
  mailer.requireConfigured();
  const { password } = input.body;
  const email = normalizeEmail(input.body.email);
  const displayName = input.body.displayName.trim();
  if (!displayName) throw validationError('Display name must not be blank.');
  const passwordHash = await hashPassword(password);
  let account;
  try {
    account = await withTransaction(async (client) => {
      const profile = await repository.createUserProfile({ email, displayName }, client);
      await repository.createCredentials({ userId: profile.id, passwordHash }, client);
      const code = await storeEmailCode(client, profile.id);
      return { id: profile.id, code };
    });
  } catch (error) {
    if (error.code === '23505') throw identityConflict();
    throw error;
  }
  await mailer.sendVerification({ email, code: account.code });
  return { id: account.id, status: 'pending_verification' };
}

// Gửi lại OTP cho tài khoản chưa xác minh; luôn trả success để không lộ email tồn tại.
export async function requestOtp({ input }) {
  const { config, mailer } = getAuthContext();
  requireJwtConfig(config);
  mailer.requireConfigured();
  const email = normalizeEmail(input.body.email);
  const code = await withTransaction(async (client) => {
    const account = await repository.findLocalUser({ email, lock: true }, client);
    if (!account || account.status !== 'active' || account.emailVerifiedAt) return undefined;
    return storeEmailCode(client, account.id);
  });
  if (code) await mailer.sendVerification({ email, code });
  return { success: true };
}

// Xác minh OTP với auth provider.
export async function verifyOtp({ input }) {
  const { config } = getAuthContext();
  requireJwtConfig(config);
  const valid = await withTransaction(async (client) => {
    const challenge = await repository.findEmailChallenge({ email: normalizeEmail(input.body.email) }, client);
    if (!challenge) return false;
    const hash = challengeHash(`${challenge.userId}:${input.body.code}`);
    if (!timingSafeEqual(Buffer.from(hash), Buffer.from(challenge.secretHash))) {
      await repository.failEmailChallenge({ userId: challenge.userId }, client);
      return false;
    }
    await repository.completeEmailVerification({ userId: challenge.userId }, client);
    return true;
  });
  if (!valid) throw unauthorized('Verification code is invalid, expired or exhausted.');
  return { success: true };
}

// Xác thực thông tin đăng nhập và cấp phiên.
export async function login({ input }) {
  const { config } = getAuthContext();
  requireJwtConfig(config);
  return withTransaction(async (client) => {
    const account = await repository.findLocalUser({ email: normalizeEmail(input.body.email), lock: true }, client);
    const valid = await verifyPassword(input.body.password, account?.passwordHash);
    if (!valid || !account || account.status !== 'active') throw invalidCredentials();
    if (!account.emailVerifiedAt) throw forbidden('Verify your email before signing in.');
    if (account.passwordHash.startsWith('scrypt:') && Buffer.byteLength(input.body.password, 'utf8') <= 72) {
      await repository.upgradePasswordHash(
        { userId: account.id, passwordHash: await hashPassword(input.body.password) },
        client,
      );
    }
    return issueSession(client, account.id);
  });
}

// Đăng nhập bằng Google ID token (mobile).
export async function googleLogin({ input }) {
  const { config, google } = getAuthContext();
  requireJwtConfig(config);
  const identity = await google.verifyIdToken(input.body.idToken);
  return signInGoogle(identity);
}

// Liên kết Google với tài khoản đang đăng nhập.
export async function linkGoogle({ user, input }) {
  const { config, google } = getAuthContext();
  requireJwtConfig(config);
  const identity = await google.verifyIdToken(input.body.idToken);
  try {
    await withTransaction(async (client) => {
      await repository.lockIdentity({ subject: identity.subject }, client);
      const profile = await findProfile({ userId: user.id, db: client });
      if (!profile) throw notFound('User was not found.');
      const existing = await repository.findUserByIdentity({ subject: identity.subject }, client);
      if (existing?.id === user.id) return;
      if (existing) throw identityConflict();
      await repository.linkIdentity({ userId: user.id, subject: identity.subject }, client);
    });
  } catch (error) {
    if (error.code === '23505') throw identityConflict();
    throw error;
  }
  return { success: true };
}

// Tạo yêu cầu OAuth 2.0 với PKCE; auth.controller.js lưu state vào cookie và redirect.
export async function googleAuthorize() {
  const { config, google } = getAuthContext();
  requireJwtConfig(config);
  google.requireCodeConfig();
  const state = createRefreshToken();
  const nonce = createRefreshToken();
  const codeVerifier = createRefreshToken();
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const authorizationUrl = google.authorizationUrl({ state, nonce, codeChallenge });
  await repository.createOAuthRequest({
    stateHash: hashRefreshToken(state),
    nonce,
    codeVerifier,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
  return { state, authorizationUrl };
}

// Đổi authorization code lấy phiên; state phải khớp cookie do auth.controller.js đọc.
export async function googleCallback({ input }) {
  const { config, google } = getAuthContext();
  requireJwtConfig(config);
  const cookieState = input.oauthState;
  const { state, code, error } = input.query;
  if (!cookieState || state !== cookieState) throw unauthorized('Google OAuth state is invalid.');
  // Consume state before the network call so a failed or denied callback cannot be replayed.
  const pending = await repository.consumeOAuthRequest({ stateHash: hashRefreshToken(state) });
  if (!pending) throw unauthorized('Google OAuth state is expired or already used.');
  if (error || !code) throw unauthorized('Google sign-in was not completed.');
  return signInGoogle(await google.exchangeCode({ code, codeVerifier: pending.codeVerifier, nonce: pending.nonce }));
}

// Làm mới phiên bằng refresh token hợp lệ.
export async function refreshToken({ input }) {
  const { config } = getAuthContext();
  requireJwtConfig(config);
  const result = await withTransaction(async (client) => {
    const oldRefreshHash = hashRefreshToken(input.body.refreshToken);
    const session = await repository.findRefreshSession({ refreshHash: oldRefreshHash }, client);
    if (!session) {
      await repository.revokeReplayedRefreshToken({ refreshHash: oldRefreshHash }, client);
      return undefined;
    }
    const refreshToken = createRefreshToken();
    await repository.rotateRefreshToken(
      { sessionId: session.id, oldRefreshHash, refreshHash: hashRefreshToken(refreshToken) },
      client,
    );
    return { ...(await signAccessToken({ userId: session.userId, sessionId: session.id }, config)), refreshToken };
  });
  // Revocations must commit even though the HTTP request receives an authentication error.
  if (!result) throw unauthorized('Refresh token is invalid, expired or already used.');
  return result;
}

// Thu hồi phiên và token thiết bị liên quan.
export async function logout({ user }) {
  if (!user.sessionId) throw unauthorized('A session access token is required.');
  await withTransaction(async (client) => {
    await repository.revokeSession({ sessionId: user.sessionId, userId: user.id }, client);
    await revokeSessionDevices({ userId: user.id, sessionId: user.sessionId, db: client });
  });
  return { success: true };
}

// Gửi yêu cầu khôi phục mật khẩu.
export async function requestPasswordReset({ input }) {
  const { config, mailer } = getAuthContext();
  requireJwtConfig(config);
  mailer.requireConfigured({ reset: true });
  const email = normalizeEmail(input.body.email);
  const token = await withTransaction(async (client) => {
    const account = await repository.findLocalUser({ email, lock: true }, client);
    if (!account || account.status !== 'active') return undefined;
    const value = createRefreshToken();
    await repository.storeChallenge(
      {
        userId: account.id,
        kind: 'password_reset',
        secretHash: challengeHash(value),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      },
      client,
    );
    return value;
  });
  if (token) await mailer.sendPasswordReset({ email, token });
  return { success: true };
}

// Đặt lại mật khẩu bằng mã xác minh hợp lệ.
export async function resetPassword({ input }) {
  const { config } = getAuthContext();
  requireJwtConfig(config);
  const passwordHash = await hashPassword(input.body.newPassword);
  await withTransaction(async (client) => {
    const challenge = await repository.consumePasswordReset({ secretHash: challengeHash(input.body.token) }, client);
    if (!challenge) throw unauthorized('Password reset token is invalid or expired.');
    await repository.updatePassword({ userId: challenge.userId, passwordHash }, client);
  });
  return { success: true };
}

// Đổi mật khẩu khi đang đăng nhập: cần mật khẩu hiện tại. Giữ phiên hiện tại, thu hồi mọi phiên/thiết bị khác
// và vô hiệu link đặt lại mật khẩu còn hạn. Sai mật khẩu trả 403 (không phải 401) để app không hiểu nhầm là token hết hạn.
export async function changePassword({ user, input }) {
  if (!user.sessionId) throw unauthorized('A session access token is required.');
  const { currentPassword, newPassword } = input.body;
  if (currentPassword === newPassword) {
    throw validationError('Invalid request data.', [
      { field: 'body.newPassword', message: 'Must differ from the current password' },
    ]);
  }
  const passwordHash = await hashPassword(newPassword);
  await withTransaction(async (client) => {
    const credentials = await repository.lockCredentials({ userId: user.id }, client);
    if (!credentials) throw conflict('This account signs in with Google and has no password.');
    if (!(await verifyPassword(currentPassword, credentials.passwordHash))) {
      throw forbidden('Current password is incorrect.');
    }
    await repository.changePassword({ userId: user.id, passwordHash, keepSessionId: user.sessionId }, client);
    await revokeUserDevices({ userId: user.id, exceptSessionId: user.sessionId, db: client });
  });
  return { success: true };
}

// Đăng xuất khỏi mọi thiết bị: thu hồi tất cả phiên (kể cả phiên hiện tại) và token push.
export async function logoutAll({ user }) {
  await withTransaction(async (client) => {
    await repository.revokeUserSessions({ userId: user.id }, client);
    await revokeUserDevices({ userId: user.id, db: client });
  });
  return { success: true };
}

// Xóa tài khoản (yêu cầu của Google Play cho app có đăng ký tài khoản).
// Xác nhận lại danh tính: mật khẩu hiện tại, hoặc Google ID token mới của chính tài khoản Google đã liên kết.
// Hồ sơ bị ẩn danh hóa, phương thức đăng nhập/vai trò bị xóa, mọi phiên và thiết bị bị thu hồi ngay.
export async function deleteAccount({ user, input }) {
  const { password, idToken } = input.body ?? {};
  if (!password && !idToken) {
    throw validationError('Invalid request data.', [
      { field: 'body', message: 'Provide password or idToken to confirm' },
    ]);
  }
  // Verify the Google token before opening the transaction: it is a network call.
  let googleSubject;
  if (idToken) {
    const { google } = getAuthContext();
    googleSubject = (await google.verifyIdToken(idToken)).subject;
  }
  await withTransaction(async (client) => {
    const account = await repository.lockActiveUser({ userId: user.id }, client);
    if (!account) throw notFound('Active user was not found.');
    let confirmed = Boolean(googleSubject) && googleSubject === account.googleSubject;
    if (!confirmed && password) {
      const credentials = await repository.lockCredentials({ userId: user.id }, client);
      confirmed = Boolean(credentials) && (await verifyPassword(password, credentials.passwordHash));
    }
    if (!confirmed) throw forbidden('Could not confirm this account. Check the password or Google account.');
    await revokeUserDevices({ userId: user.id, db: client });
    await repository.anonymizeUser({ userId: user.id }, client);
  });
  return { success: true };
}

async function signInGoogle(identity) {
  try {
    return await withTransaction(async (client) => {
      await repository.lockIdentity({ subject: identity.subject }, client);
      const linkedProfile = await repository.findUserByIdentity({ subject: identity.subject }, client);
      let profile = linkedProfile;
      if (!profile) {
        const email = normalizeEmail(identity.email);
        if (identity.emailAuthoritative === true) {
          // A pending registration may contain a password set by someone other than the email owner.
          profile = await repository.findVerifiedLocalUserForGoogleLink({ email }, client);
        }
        profile ??= await repository.createUserProfile({ email, displayName: identity.displayName }, client);
      }
      if (profile.status !== 'active') throw forbidden('This account is not active.');
      if (!linkedProfile) await repository.linkIdentity({ userId: profile.id, subject: identity.subject }, client);
      return issueSession(client, profile.id);
    });
  } catch (error) {
    if (error.code === '23505') throw identityConflict();
    throw error;
  }
}
