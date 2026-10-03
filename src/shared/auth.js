import { createHash, createHmac, randomInt, timingSafeEqual, randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { env } from '../config/env.js';
import { getPool } from '../database/pool.js';
import { withTransaction } from '../database/transaction.js';
import { AppError } from './errors/app-error.js';
import { createRepository } from '../modules/auth/auth.repository.js';
import { createRepository as createUsersRepository } from '../modules/users/users.repository.js';
import { createGoogleProvider, createMailer } from '../integrations/auth-providers.js';

const authContext = new AsyncLocalStorage();

export function createAuthContext({ config = env, google = createGoogleProvider(config), mailer = createMailer(config) } = {}) {
  return { config, google, mailer };
}

const defaultContext = createAuthContext();

export function runWithAuthContext(context, work) {
  return authContext.run(context, work);
}

export function getAuthContext() {
  return authContext.getStore() ?? defaultContext;
}

export const database = () => getPool();
export const transaction = (work) => withTransaction(work);
export function challengeHash(value) {
  const { config } = getAuthContext();
  return createHmac('sha256', config.JWT_SECRET).update(`auth-challenge:${value}`).digest('hex');
}

const accessLifetimeSeconds = 15 * 60;
export const refreshLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireJwtConfig(config) {
  if (!config.JWT_SECRET || Buffer.byteLength(config.JWT_SECRET, 'utf8') < 32) {
    throw new AppError(503, 'AUTH_NOT_CONFIGURED', 'JWT signing secret is not configured.');
  }
}

export async function signAccessToken({ userId, sessionId }, config, now = Date.now()) {
  requireJwtConfig(config);
  const issuedAt = Math.floor(now / 1000);
  const expiresAt = issuedAt + accessLifetimeSeconds;
  const accessToken = jwt.sign({ sid: sessionId, iat: issuedAt, exp: expiresAt },
    Buffer.from(config.JWT_SECRET, 'utf8'), { algorithm: 'HS256', subject: userId,
      issuer: config.JWT_ISSUER, audience: config.JWT_AUDIENCE, header: { typ: 'JWT' } });
  return { accessToken, expiresAt: new Date(expiresAt * 1000).toISOString() };
}

export async function verifyAccessJwt(token, config, now = Date.now()) {
  requireJwtConfig(config);
  try {
    const { header, payload } = jwt.verify(token, Buffer.from(config.JWT_SECRET, 'utf8'), {
      algorithms: ['HS256'], issuer: config.JWT_ISSUER, audience: config.JWT_AUDIENCE,
      complete: true, clockTimestamp: Math.floor(now / 1000),
    });
    if (header.typ !== 'JWT' || typeof payload.sub !== 'string' || typeof payload.sid !== 'string' ||
      !uuid.test(payload.sub) || !uuid.test(payload.sid) || !Number.isInteger(payload.iat) || !Number.isInteger(payload.exp) ||
      payload.iat > Math.floor(now / 1000) + 60 || payload.exp <= payload.iat) throw Error();
    return { userId: payload.sub, sessionId: payload.sid };
  } catch {
    throw new AppError(401, 'INVALID_TOKEN', 'Access token is invalid or expired.');
  }
}

export function createRefreshToken() { return randomBytes(48).toString('base64url'); }
export function hashRefreshToken(token) { return createHash('sha256').update(token).digest('hex'); }

const bcryptRounds = 12;
const dummyPasswordHash = '$2b$12$CdlpXTRZQwsljZvS6AZl2O/7KyK/FxCL9mEN/l3Kt5jPZMySdH.xq';
// Read old hashes so existing users can migrate on a successful login.
const deriveLegacy = promisify(scrypt);
const legacyOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  if (Buffer.byteLength(password, 'utf8') > 72) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Password must not exceed 72 UTF-8 bytes.');
  }
  return bcrypt.hash(password, bcryptRounds);
}

export async function verifyPassword(password, stored) {
  if (/^scrypt:[0-9a-f]{32}:[0-9a-f]{128}$/.test(stored ?? '')) {
    const [, salt, encoded] = stored.split(':');
    const actual = await deriveLegacy(password, salt, 64, legacyOptions);
    return timingSafeEqual(actual, Buffer.from(encoded, 'hex'));
  }
  const withinLimit = Buffer.byteLength(password, 'utf8') <= 72;
  // Unknown accounts still compare against a hash with the same cost.
  const valid = await bcrypt.compare(withinLimit ? password : '', stored || dummyPasswordHash);
  return !!stored && withinLimit && valid;
}

export const invalidCredentials = () => new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
export const conflict = () => new AppError(409, 'IDENTITY_CONFLICT', 'This email or Google identity is already registered. Sign in to the existing account to link Google.');
export const normalizeEmail = (email) => email.trim().toLowerCase();

export async function issueSession(client, userId) {
  const { config } = getAuthContext();
  const refreshToken = createRefreshToken();
  const { id: sessionId } = await createRepository(client).createSession({ userId,
    refreshHash: hashRefreshToken(refreshToken), expiresAt: new Date(Date.now() + refreshLifetimeMs) });
  return { ...await signAccessToken({ userId, sessionId }, config), refreshToken,
    user: await createUsersRepository(client).getProfile({ userId }) };
}
export async function storeEmailCode(repository, userId) {
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  await repository.storeChallenge({ userId, kind: 'email_verification',
    secretHash: challengeHash(`${userId}:${code}`), expiresAt: new Date(Date.now() + 10 * 60 * 1000) });
  return code;
}
async function signInGoogle(identity) {
  try {
    return await transaction(async (client) => {
      const repository = createRepository(client);
      await repository.lockIdentity({ subject: identity.subject });
      let profile = await repository.findUserByIdentity({ subject: identity.subject });
      if (!profile) {
        profile = await repository.createUserProfile({ email: identity.email, displayName: identity.displayName });
        await repository.linkIdentity({ userId: profile.id, subject: identity.subject });
      }
      if (profile.status !== 'active') throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is not active.');
      return issueSession(client, profile.id);
    });
  } catch (error) {
    // A duplicate email never grants access to an existing account without proof of that account.
    if (error.code === '23505') throw conflict();
    throw error;
  }
}

export async function requestOtp({ input }) {
  const { config, mailer } = getAuthContext();
  requireJwtConfig(config);
  mailer.requireConfigured();
  const email = normalizeEmail(input.body.email);
  const code = await transaction(async (client) => {
    const repository = createRepository(client);
    const account = await repository.findLocalUser({ email, lock: true });
    if (!account || account.status !== 'active' || account.emailVerifiedAt) return undefined;
    return storeEmailCode(repository, account.id);
  });
  if (code) await mailer.sendVerification({ email, code });
  return { success: true };
}

export async function googleLogin({ input }) {
  const { config, google } = getAuthContext();
  requireJwtConfig(config);
  const identity = await google.verifyIdToken(input.body.idToken);
  return signInGoogle(identity);
}

export async function linkGoogle({ user, input }) {
  const { config, google } = getAuthContext();
  requireJwtConfig(config);
  const identity = await google.verifyIdToken(input.body.idToken);
  try {
    await transaction(async (client) => {
      const profile = await createUsersRepository(client).getProfile({ userId: user.id });
      if (!profile) throw new AppError(404, 'USER_NOT_FOUND', 'User was not found.');
      const repository = createRepository(client);
      const existing = await repository.findUserByIdentity({ subject: identity.subject });
      if (existing?.id === user.id) return;
      if (existing) throw conflict();
      await repository.linkIdentity({ userId: user.id, subject: identity.subject });
    });
  } catch (error) {
    if (error.code === '23505') throw conflict();
    throw error;
  }
  return { success: true };
}

export async function googleAuthorize() {
  const { config, google } = getAuthContext();
  requireJwtConfig(config);
  google.requireCodeConfig();
  const state = createRefreshToken();
  const nonce = createRefreshToken();
  const codeVerifier = createRefreshToken();
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const authorizationUrl = google.authorizationUrl({ state, nonce, codeChallenge });
  await createRepository(database()).createOAuthRequest({ stateHash: hashRefreshToken(state), nonce,
    codeVerifier, expiresAt: new Date(Date.now() + 10 * 60 * 1000) });
  return { state, authorizationUrl };
}

export async function googleCallback({ input }) {
  const { config, google } = getAuthContext();
  requireJwtConfig(config);
  const cookieState = input.oauthState;
  const { state, code, error } = input.query;
  if (!cookieState || state !== cookieState) throw new AppError(401, 'INVALID_OAUTH_STATE', 'Google OAuth state is invalid.');
  // Consume state before the network call so a failed or denied callback cannot be replayed.
  const pending = await createRepository(database()).consumeOAuthRequest({ stateHash: hashRefreshToken(state) });
  if (!pending) throw new AppError(401, 'INVALID_OAUTH_STATE', 'Google OAuth state is expired or already used.');
  if (error || !code) throw new AppError(401, 'GOOGLE_LOGIN_CANCELLED', 'Google sign-in was not completed.');
  return signInGoogle(await google.exchangeCode({ code, codeVerifier: pending.codeVerifier, nonce: pending.nonce }));
}

export async function verifyAccessToken(token) {
  const { config } = getAuthContext();
  const { userId, sessionId } = await verifyAccessJwt(token, config);
  const identity = await createRepository(database()).findActiveIdentity({ userId, sessionId });
  if (!identity) throw new AppError(401, 'INVALID_TOKEN', 'Access token belongs to an inactive or revoked session.');
  return { ...identity, sessionId };
}
