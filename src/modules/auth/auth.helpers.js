import { createHash, createHmac, randomInt, timingSafeEqual, randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { env } from '../../config/env.js';
import { conflict, unauthorized, unavailable, validationError } from '../../shared/errors/app-error.js';
import { createGoogleProvider, createMailer } from '../../integrations/auth-providers.js';
import { findProfile } from '../users/users.service.js';
import * as repository from './auth.repository.js';

// JWT, passwords, one-time codes and the per-app auth context (config, Google, mailer).

const authContext = new AsyncLocalStorage();

export function createAuthContext({
  config = env,
  google = createGoogleProvider(config),
  mailer = createMailer(config),
} = {}) {
  return { config, google, mailer };
}

const defaultContext = createAuthContext();

export function runWithAuthContext(context, work) {
  return authContext.run(context, work);
}

export function getAuthContext() {
  return authContext.getStore() ?? defaultContext;
}

export function challengeHash(value) {
  const { config } = getAuthContext();
  return createHmac('sha256', config.JWT_SECRET).update(`auth-challenge:${value}`).digest('hex');
}

const accessLifetimeSeconds = 15 * 60;
const refreshLifetimeMs = 30 * 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function requireJwtConfig(config) {
  if (!config.JWT_SECRET || Buffer.byteLength(config.JWT_SECRET, 'utf8') < 32) {
    throw unavailable('JWT signing secret is not configured.');
  }
}

export async function signAccessToken({ userId, sessionId }, config, now = Date.now()) {
  requireJwtConfig(config);
  const issuedAt = Math.floor(now / 1000);
  const expiresAt = issuedAt + accessLifetimeSeconds;
  const accessToken = jwt.sign(
    { sid: sessionId, iat: issuedAt, exp: expiresAt },
    Buffer.from(config.JWT_SECRET, 'utf8'),
    {
      algorithm: 'HS256',
      subject: userId,
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
      header: { typ: 'JWT' },
    },
  );
  return { accessToken, expiresAt: new Date(expiresAt * 1000).toISOString() };
}

export async function verifyAccessJwt(token, config, now = Date.now()) {
  requireJwtConfig(config);
  try {
    const { header, payload } = jwt.verify(token, Buffer.from(config.JWT_SECRET, 'utf8'), {
      algorithms: ['HS256'],
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
      complete: true,
      clockTimestamp: Math.floor(now / 1000),
    });
    if (
      header.typ !== 'JWT' ||
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      !uuid.test(payload.sub) ||
      !uuid.test(payload.sid) ||
      !Number.isInteger(payload.iat) ||
      !Number.isInteger(payload.exp) ||
      payload.iat > Math.floor(now / 1000) + 60 ||
      payload.exp <= payload.iat
    )
      throw Error();
    return { userId: payload.sub, sessionId: payload.sid };
  } catch {
    throw unauthorized('Access token is invalid or expired.');
  }
}

// Used by the authenticate middleware: a valid JWT must also belong to an active session.
export async function verifyAccessToken(token) {
  const { config } = getAuthContext();
  const { userId, sessionId } = await verifyAccessJwt(token, config);
  const identity = await repository.findActiveIdentity({ userId, sessionId });
  if (!identity) throw unauthorized('Access token belongs to an inactive or revoked session.');
  return { ...identity, sessionId };
}

export function createRefreshToken() {
  return randomBytes(48).toString('base64url');
}
export function hashRefreshToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

const bcryptRounds = 12;
const dummyPasswordHash = '$2b$12$CdlpXTRZQwsljZvS6AZl2O/7KyK/FxCL9mEN/l3Kt5jPZMySdH.xq';
// Read old hashes so existing users can migrate on a successful login.
const deriveLegacy = promisify(scrypt);
const legacyOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  if (Buffer.byteLength(password, 'utf8') > 72) {
    throw validationError('Password must not exceed 72 UTF-8 bytes.');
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

export const invalidCredentials = () => unauthorized('Email or password is incorrect.');
export const identityConflict = () =>
  conflict('This email or Google identity is already registered. Sign in to the existing account to link Google.');
export const normalizeEmail = (email) => email.trim().toLowerCase();

export async function issueSession(client, userId) {
  const { config } = getAuthContext();
  const refreshToken = createRefreshToken();
  const { id: sessionId } = await repository.createSession(
    {
      userId,
      refreshHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(Date.now() + refreshLifetimeMs),
    },
    client,
  );
  return {
    ...(await signAccessToken({ userId, sessionId }, config)),
    refreshToken,
    user: await findProfile({ userId, db: client }),
  };
}

export async function storeEmailCode(client, userId) {
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  await repository.storeChallenge(
    {
      userId,
      kind: 'email_verification',
      secretHash: challengeHash(`${userId}:${code}`),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    },
    client,
  );
  return code;
}
