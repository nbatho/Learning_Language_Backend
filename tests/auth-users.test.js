import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, generateKeyPairSync, randomUUID, scryptSync } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { OAuth2Client } from 'google-auth-library';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { AppError } from '../src/shared/errors/app-error.js';
import { createGoogleProvider, createMailer } from '../src/integrations/auth-providers.js';
import { hashPassword, verifyPassword, signAccessToken, verifyAccessJwt } from '../src/modules/auth/auth.helpers.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

const config = parseEnv({ NODE_ENV: 'test', JWT_SECRET: 'test-only-secret-'.repeat(4),
  GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/v2/auth/google/callback',
  AUTH_RATE_LIMIT_MAX: 1000, RATE_LIMIT_MAX: 1000 });
let db, pool;
const emails = new Map();
const identities = new Map();
let exchange;
const mailer = {
  requireConfigured() {},
  async sendVerification({ email, code }) { emails.set(email, { ...emails.get(email), code }); },
  async sendPasswordReset({ email, token }) { emails.set(email, { ...emails.get(email), token }); },
};
const google = {
  ...createGoogleProvider(config),
  async verifyIdToken(token) {
    const identity = identities.get(token);
    if (!identity) throw new AppError(401, 'Invalid Google token.');
    return identity;
  },
  async exchangeCode(input) {
    exchange = input;
    return { subject: `browser-${input.code}`, email: `${input.code}@browser.example.com`, displayName: 'Browser user' };
  },
};
const makeApp = (options = {}) => createApp({ config, pool, google, mailer,
  healthRepository: { checkDatabase: async () => {} }, ...options });
const emailFor = () => `${randomUUID()}@example.com`;
const bearer = (session) => `Bearer ${session.accessToken}`;
async function googleSession(app, email = emailFor(), subject = randomUUID()) {
  const token = randomUUID();
  identities.set(token, { subject, email, displayName: 'Google learner' });
  return (await request(app).post('/api/v2/auth/google').send({ idToken: token }).expect(200)).body.data;
}
async function localSession(app, email = emailFor()) {
  await request(app).post('/api/v2/auth/register').send({ email, password: 'password123', displayName: 'Learner' }).expect(201);
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code: emails.get(email).code }).expect(200);
  return (await request(app).post('/api/v2/auth/login').send({ email, password: 'password123' }).expect(200)).body.data;
}

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  // PGlite has one connection; serialize checked-out transactions like a pool of size one.
  let pending = Promise.resolve();
  pool = {
    query: (...args) => db.query(...args),
    async connect() {
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const previous = pending;
      pending = previous.then(() => gate);
      await previous;
      return { query: (...args) => db.query(...args), release };
    },
  };
});
after(async () => { await db?.close(); });

test('registration, OTP, login and profile updates work through the HTTP API with private credentials', async () => {
  const app = makeApp();
  const email = emailFor();
  await request(app).post('/api/v2/auth/register').send({ email, password: 'short', displayName: 'Learner' }).expect(422);
  await request(app).post('/api/v2/auth/register').send({ email, password: 'password123', displayName: '   ' }).expect(422);
  const registration = await request(app).post('/api/v2/auth/register')
    .send({ email: email.toUpperCase(), password: 'password123', displayName: ' Learner ' }).expect(201);
  assert.equal(registration.body.data.status, 'pending_verification');
  assert.deepEqual(Object.keys(registration.body.data).sort(), ['id', 'status']);
  assert.match(emails.get(email).code, /^\d{6}$/);
  await request(app).post('/api/v2/auth/register').send({ email, password: 'password123', displayName: 'Other' }).expect(409);
  await request(app).post('/api/v2/auth/login').send({ email, password: 'wrong' }).expect(401);
  const pending = await request(app).post('/api/v2/auth/login').send({ email, password: 'password123' }).expect(403);
  assert.equal(pending.body.error.code, 'FORBIDDEN');
  const wrongCode = emails.get(email).code === '000000' ? '000001' : '000000';
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code: wrongCode }).expect(401);
  assert.equal((await db.query('SELECT attempts FROM learning.learning_auth_challenges WHERE user_id=$1', [registration.body.data.id])).rows[0].attempts, 1);
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code: emails.get(email).code }).expect(200);
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code: emails.get(email).code }).expect(401);
  const session = (await request(app).post('/api/v2/auth/login').send({ email: email.toUpperCase(), password: 'password123' }).expect(200)).body.data;
  assert.equal(session.user.email, email);
  assert.deepEqual(session.user.roles, ['learner']);
  assert.equal(session.user.displayName, 'Learner');
  const profile = await request(app).get('/api/v2/users/me').set('Authorization', bearer(session)).expect(200);
  assert.equal(profile.body.data.id, registration.body.data.id);
  assert.equal(profile.headers['cache-control'], 'no-store');
  const displayName = "Học viên ' ; DROP TABLE users; --";
  const updated = await request(app).patch('/api/v2/users/me').set('Authorization', bearer(session))
    .send({ displayName, preferredLanguage: 'zh', timezone: 'Asia/Ho_Chi_Minh', uiLocale: 'vi', explanationLocale: 'en' }).expect(200);
  assert.equal(updated.body.data.displayName, displayName);
  assert.equal(updated.body.data.preferredLanguage, 'zh');
  await request(app).patch('/api/v2/users/me/preferences').set('Authorization', bearer(session)).send({ preferredLanguage: 'en' }).expect(200);
  await request(app).patch('/api/v2/users/me').set('Authorization', bearer(session)).send({ userId: randomUUID() }).expect(422);
  await request(app).patch('/api/v2/users/me').set('Authorization', bearer(session)).send({ roles: ['content_admin'] }).expect(422);
  await request(app).patch('/api/v2/users/me').set('Authorization', bearer(session)).send({ timezone: 'invalid-zone' }).expect(422);
  await request(app).patch('/api/v2/users/me').set('Authorization', bearer(session)).send({}).expect(422);
  const credentials = (await db.query('SELECT password_hash FROM learning.learning_local_credentials WHERE user_id=$1', [session.user.id])).rows[0];
  assert.match(credentials.password_hash, /^\$2b\$12\$/);
  assert.equal(await bcrypt.compare('password123', credentials.password_hash), true);
  assert.ok(!credentials.password_hash.includes('password123'));
  const storedSession = (await db.query('SELECT refresh_hash FROM learning.learning_auth_sessions WHERE user_id=$1', [session.user.id])).rows[0];
  assert.notEqual(storedSession.refresh_hash, session.refreshToken);
  assert.equal(storedSession.refresh_hash, createHash('sha256').update(session.refreshToken).digest('hex'));
});

test('Google subjects identify users; third-party email collisions require authenticated linking', async () => {
  const app = makeApp();
  const email = emailFor();
  const local = await localSession(app, email);
  const token = randomUUID();
  identities.set(token, { email, subject: randomUUID(), displayName: 'Google' });
  await request(app).post('/api/v2/auth/google').send({ idToken: token }).expect(409);
  await request(app).post('/api/v2/auth/google/link').set('Authorization', bearer(local)).send({ idToken: token }).expect(200);
  await request(app).post('/api/v2/auth/google/link').set('Authorization', bearer(local)).send({ idToken: token }).expect(200);
  const linked = (await request(app).post('/api/v2/auth/google').send({ idToken: token }).expect(200)).body.data;
  assert.equal(linked.user.id, local.user.id);
  identities.get(token).email = emailFor();
  const sameSubject = (await request(app).post('/api/v2/auth/google').send({ idToken: token }).expect(200)).body.data;
  assert.equal(sameSubject.user.id, local.user.id);
  const other = await googleSession(app);
  await request(app).post('/api/v2/auth/google/link').set('Authorization', bearer(other)).send({ idToken: token }).expect(409);
  await request(app).post('/api/v2/auth/google').send({ idToken: 'not-valid' }).expect(401);
  await db.query("UPDATE learning.learning_users SET status='suspended' WHERE id=$1", [local.user.id]);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(linked)).expect(401);
  await request(app).post('/api/v2/auth/google').send({ idToken: token }).expect(403);
  await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: linked.refreshToken }).expect(401);
});

test('Google links a verified password account and reuses its profile for both sign-in methods', async () => {
  const app = makeApp();
  const email = `${randomUUID()}@gmail.com`;
  const local = await localSession(app, email);
  const idToken = randomUUID();
  identities.set(idToken, { email: email.toUpperCase(), emailAuthoritative: true, subject: randomUUID(), displayName: 'Google' });
  const signIn = () => request(app).post('/api/v2/auth/google').send({ idToken });
  for (const response of await Promise.all([signIn().expect(200), signIn().expect(200)])) {
    assert.equal(response.body.data.user.id, local.user.id);
    assert.equal(response.body.data.user.displayName, 'Learner');
  }
  const password = await request(app).post('/api/v2/auth/login').send({ email, password: 'password123' }).expect(200);
  assert.equal(password.body.data.user.id, local.user.id);

  const otherToken = randomUUID();
  identities.set(otherToken, { ...identities.get(idToken), subject: randomUUID() });
  await request(app).post('/api/v2/auth/google').send({ idToken: otherToken }).expect(409);
  const linked = await signIn().expect(200);
  assert.equal(linked.body.data.user.id, local.user.id);
});

test('Google cannot auto-link a pending or suspended password account', async () => {
  const app = makeApp();
  const email = `${randomUUID()}@gmail.com`;
  const registration = await request(app).post('/api/v2/auth/register')
    .send({ email, password: 'password123', displayName: 'Learner' }).expect(201);
  const id = registration.body.data.id;
  const idToken = randomUUID();
  identities.set(idToken, { email, emailAuthoritative: true, subject: randomUUID(), displayName: 'Google' });
  const signIn = () => request(app).post('/api/v2/auth/google').send({ idToken });

  await signIn().expect(409);
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code: emails.get(email).code }).expect(200);
  await db.query("UPDATE learning.learning_users SET status='suspended' WHERE id=$1", [id]);
  await signIn().expect(403);
  const { rows } = await db.query('SELECT subject FROM learning.learning_user_identities WHERE user_id=$1', [id]);
  assert.deepEqual(rows, []);

  await db.query("UPDATE learning.learning_users SET status='active' WHERE id=$1", [id]);
  const response = await signIn().expect(200);
  assert.equal(response.body.data.user.id, id);
});

test('refresh rotation rejects replay and revokes the affected session; logout only revokes its session', async () => {
  const app = makeApp();
  const original = await googleSession(app);
  const rotated = (await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: original.refreshToken }).expect(200)).body.data;
  assert.notEqual(rotated.refreshToken, original.refreshToken);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(rotated)).expect(200);
  await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: original.refreshToken }).expect(401);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(rotated)).expect(401);
  await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: rotated.refreshToken }).expect(401);
  const email = emailFor(), subject = randomUUID();
  const first = await googleSession(app, email, subject);
  const second = await googleSession(app, email, subject);
  await request(app).post('/api/v2/auth/logout').set('Authorization', bearer(first)).expect(200);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(first)).expect(401);
  await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: first.refreshToken }).expect(401);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(second)).expect(200);
});

test('concurrent refresh requests cannot use the same refresh token twice', async () => {
  const app = makeApp();
  const session = await googleSession(app);
  const results = await Promise.all([1, 2].map(() => request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: session.refreshToken })));
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 401]);
  const success = results.find((response) => response.status === 200).body.data;
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(success)).expect(401);
});

test('OTP attempt limits, resend and expiry are enforced', async () => {
  const app = makeApp();
  const email = emailFor();
  const registration = (await request(app).post('/api/v2/auth/register').send({ email, password: 'password123', displayName: 'Learner' }).expect(201)).body.data;
  const code = emails.get(email).code;
  const wrongCode = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) await request(app).post('/api/v2/auth/otp/verify').send({ email, code: wrongCode }).expect(401);
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code }).expect(401);
  await request(app).post('/api/v2/auth/otp/request').send({ email }).expect(200);
  await db.query("UPDATE learning.learning_auth_challenges SET expires_at=now()-interval '1 second' WHERE user_id=$1", [registration.id]);
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code: emails.get(email).code }).expect(401);
  await request(app).post('/api/v2/auth/otp/request').send({ email }).expect(200);
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code: emails.get(email).code }).expect(200);
  const unknown = emailFor();
  await request(app).post('/api/v2/auth/otp/request').send({ email: unknown }).expect(200);
  assert.equal(emails.has(unknown), false);
});

test('password recovery hides account existence, consumes tokens once and revokes every existing session', async () => {
  const app = makeApp();
  const email = emailFor();
  const original = await localSession(app, email);
  const unknown = emailFor();
  const missing = await request(app).post('/api/v2/auth/password/reset-request').send({ email: unknown }).expect(200);
  const known = await request(app).post('/api/v2/auth/password/reset-request').send({ email }).expect(200);
  assert.deepEqual(known.body.data, missing.body.data);
  assert.deepEqual(known.body.data, { success: true });
  assert.equal(emails.has(unknown), false);
  const token = emails.get(email).token;
  await request(app).post('/api/v2/auth/password/reset').send({ token: 'invalid', newPassword: 'newpassword123' }).expect(401);
  await request(app).post('/api/v2/auth/password/reset').send({ token, newPassword: 'short' }).expect(422);
  await request(app).post('/api/v2/auth/password/reset').send({ token, newPassword: 'newpassword123' }).expect(200);
  await request(app).post('/api/v2/auth/password/reset').send({ token, newPassword: 'newpassword123' }).expect(401);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(original)).expect(401);
  await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: original.refreshToken }).expect(401);
  await request(app).post('/api/v2/auth/login').send({ email, password: 'password123' }).expect(401);
  await request(app).post('/api/v2/auth/login').send({ email, password: 'newpassword123' }).expect(200);
  await request(app).post('/api/v2/auth/password/reset-request').send({ email }).expect(200);
  await db.query("UPDATE learning.learning_auth_challenges SET expires_at=now()-interval '1 second' WHERE user_id=$1 AND kind='password_reset'", [original.user.id]);
  await request(app).post('/api/v2/auth/password/reset').send({ token: emails.get(email).token, newPassword: 'thirdpassword123' }).expect(401);
});

test('role administration checks current database permissions and writes an audit only for changes', async () => {
  const app = makeApp();
  const admin = await googleSession(app);
  const learner = await googleSession(app);
  await request(app).get(`/api/v2/users/roles?userId=${learner.user.id}`).set('Authorization', bearer(learner)).expect(403);
  await db.query("INSERT INTO learning.learning_user_roles (user_id, role) VALUES ($1, 'content_admin')", [admin.user.id]);
  for (let i = 0; i < 2; i++) {
    await request(app).post('/api/v2/users/roles').set('Authorization', bearer(admin)).send({ userId: learner.user.id, role: 'reviewer' }).expect(200);
  }
  const list = await request(app).get(`/api/v2/users/roles?userId=${learner.user.id}`).set('Authorization', bearer(admin)).expect(200);
  assert.deepEqual(list.body.data, ['learner', 'reviewer']);
  const updated = await request(app).get('/api/v2/users/me').set('Authorization', bearer(learner)).expect(200);
  assert.deepEqual(updated.body.data.roles, ['learner', 'reviewer']);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM learning.learning_audit_events WHERE entity_id=$1 AND action='user.role_assigned'", [learner.user.id])).rows[0].n, 1);
  await request(app).delete(`/api/v2/users/roles/reviewer?userId=${learner.user.id}`).set('Authorization', bearer(admin)).expect(200);
  await request(app).delete(`/api/v2/users/roles/content_admin?userId=${admin.user.id}`).set('Authorization', bearer(admin)).expect(409);
  await request(app).post('/api/v2/users/roles').set('Authorization', bearer(admin)).send({ userId: randomUUID(), role: 'reviewer' }).expect(404);
  await request(app).post('/api/v2/users/roles').set('Authorization', bearer(admin)).send({ userId: learner.user.id, role: 'admin' }).expect(422);
  await db.query("DELETE FROM learning.learning_user_roles WHERE user_id=$1 AND role='content_admin'", [admin.user.id]);
  await request(app).get(`/api/v2/users/roles?userId=${learner.user.id}`).set('Authorization', bearer(admin)).expect(403);
});

test('browser Google OAuth binds state to its HttpOnly cookie, PKCE verifier and a single-use callback', async () => {
  const app = makeApp();
  const browser = request.agent(app);
  const start = await browser.get('/api/v2/auth/google/authorize').expect(302);
  assert.match(start.headers['set-cookie'][0], /HttpOnly/);
  assert.match(start.headers['set-cookie'][0], /SameSite=Lax/);
  const url = new URL(start.headers.location);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('scope'), /openid/);
  const state = url.searchParams.get('state');
  await request(app).get('/api/v2/auth/google/callback').query({ state, code: 'missing-cookie' }).expect(401);
  const callback = await browser.get('/api/v2/auth/google/callback').query({ state, code: randomUUID(), scope: 'openid email profile', authuser: '0', prompt: 'none' }).expect(200);
  assert.equal(exchange.nonce, url.searchParams.get('nonce'));
  assert.equal(createHash('sha256').update(exchange.codeVerifier).digest('base64url'), url.searchParams.get('code_challenge'));
  assert.match(callback.headers['set-cookie'][0], /Expires=/);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(callback.body.data)).expect(200);
  await browser.get('/api/v2/auth/google/callback').query({ state, code: randomUUID() }).expect(401);
  const deniedStart = await browser.get('/api/v2/auth/google/authorize').expect(302);
  const deniedState = new URL(deniedStart.headers.location).searchParams.get('state');
  const denied = await browser.get('/api/v2/auth/google/callback').query({ state: deniedState, error: 'access_denied' }).expect(401);
  assert.equal(denied.body.error.code, 'UNAUTHORIZED');
});

test('browser Google OAuth links an existing verified password account', async () => {
  const email = emailFor();
  const identity = { email, emailAuthoritative: true, subject: randomUUID(), displayName: 'Google Workspace' };
  const app = makeApp({ google: { ...google, exchangeCode: async () => identity } });
  const local = await localSession(app, email);
  const browser = request.agent(app);
  const start = await browser.get('/api/v2/auth/google/authorize').expect(302);
  const state = new URL(start.headers.location).searchParams.get('state');
  const callback = await browser.get('/api/v2/auth/google/callback').query({ state, code: randomUUID() }).expect(200);
  assert.equal(callback.body.data.user.id, local.user.id);
});

test('missing integrations fail closed and authentication has a separate rate limit', async () => {
  const app = makeApp({ config: parseEnv({ NODE_ENV: 'test', JWT_SECRET: config.JWT_SECRET }), google: undefined, mailer: undefined });
  await request(app).post('/api/v2/auth/google').send({ idToken: 'not-valid' }).expect(503);
  await request(app).post('/api/v2/auth/register').send({ email: emailFor(), password: 'password123', displayName: 'Learner' }).expect(503);
  const limited = makeApp({ config: { ...config, AUTH_RATE_LIMIT_MAX: 1 } });
  await googleSession(limited);
  await request(limited).post('/api/v2/auth/google').send({ idToken: 'not-valid' }).expect(429);
  await request(limited).get('/health').expect(200);
});

test('fixed controllers keep service dependencies isolated between concurrent app requests', async () => {
  const otherConfig = { ...config, JWT_SECRET: 'second-app-only-secret-'.repeat(4),
    JWT_ISSUER: 'second-api', JWT_AUDIENCE: 'second-app' };
  const firstApp = makeApp();
  const secondApp = makeApp({ config: otherConfig });
  const [first, second] = await Promise.all([googleSession(firstApp), googleSession(secondApp)]);
  assert.equal((await verifyAccessJwt(first.accessToken, config)).userId, first.user.id);
  assert.equal((await verifyAccessJwt(second.accessToken, otherConfig)).userId, second.user.id);
  const profiles = await Promise.all([
    request(firstApp).get('/api/v2/users/me').set('Authorization', bearer(first)).expect(200),
    request(secondApp).get('/api/v2/users/me').set('Authorization', bearer(second)).expect(200),
  ]);
  assert.deepEqual(profiles.map((response) => response.body.data.id), [first.user.id, second.user.id]);
  await request(firstApp).get('/api/v2/users/me').set('Authorization', bearer(second)).expect(401);
  await request(secondApp).get('/api/v2/users/me').set('Authorization', bearer(first)).expect(401);
});

test('Resend sends OTP and password reset emails with an encoded reset token and request timeout', async () => {
  const sent = [];
  const emailConfig = { RESEND_API_KEY: 're_test_key', RESEND_FROM: 'Learning Language <auth@example.com>',
    PASSWORD_RESET_URL: 'https://app.example.com/reset?lang=vi' };
  const delivery = createMailer(emailConfig, { client: { emails: { async send(message, options) {
    sent.push(message);
    assert.ok(options.signal instanceof AbortSignal);
    return { data: { id: randomUUID() }, error: null };
  } } } });
  await delivery.sendVerification({ email: 'learner@example.com', code: '123456' });
  await delivery.sendPasswordReset({ email: 'learner@example.com', token: 'token&other=value' });
  assert.equal(sent[0].from, emailConfig.RESEND_FROM);
  assert.equal(sent[0].to, 'learner@example.com');
  assert.match(sent[0].text, /123456/);
  const url = new URL(sent[1].text.match(/https:\/\/\S+/)[0]);
  assert.equal(url.searchParams.get('token'), 'token&other=value');
  assert.equal(url.searchParams.get('lang'), 'vi');
  assert.equal(url.searchParams.has('other'), false);
});

test('Resend errors and incomplete configuration are mapped without leaking provider details', async () => {
  const emailConfig = { RESEND_API_KEY: 're_test_key', RESEND_FROM: 'auth@example.com' };
  for (const response of [{ data: null, error: { message: 'private-provider-detail' } }, { data: null, error: null }, 'throw']) {
    const delivery = createMailer(emailConfig, { client: { emails: { async send() {
      if (response === 'throw') throw Error('private-provider-detail');
      return response;
    } } } });
    await assert.rejects(delivery.sendVerification({ email: 'learner@example.com', code: '123456' }),
      (error) => error.status === 503 && error.code === 'SERVICE_UNAVAILABLE' && !error.message.includes('private-provider-detail'));
  }
  for (const missing of ['RESEND_API_KEY', 'RESEND_FROM']) {
    assert.throws(() => createMailer({ ...emailConfig, [missing]: '' }).requireConfigured(), { status: 503, code: 'SERVICE_UNAVAILABLE' });
  }
  assert.throws(() => createMailer(emailConfig).sendPasswordReset({ email: 'learner@example.com', token: 'token' }),
    { status: 503, code: 'SERVICE_UNAVAILABLE' });
});

test('bcrypt supports 72 UTF-8 bytes and rejects truncation for hashing, verification and API inputs', async () => {
  const password = 'ậ'.repeat(24); // 72 bytes, 24 characters.
  const hash = await hashPassword(password);
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword(password + 'x', hash), false);
  assert.equal(await verifyPassword('wrong-password', hash), false);
  assert.equal(await verifyPassword(password, undefined), false);
  await assert.rejects(hashPassword(password + 'x'), { status: 422 });
  const app = makeApp();
  for (const oversized of ['a'.repeat(73), 'ậ'.repeat(25)]) {
    await request(app).post('/api/v2/auth/register').send({ email: emailFor(), password: oversized, displayName: 'Learner' }).expect(422);
    await request(app).post('/api/v2/auth/password/reset').send({ token: 'token', newPassword: oversized }).expect(422);
  }
});

test('legacy scrypt credentials upgrade on successful login and retain existing sessions', async () => {
  const app = makeApp(), email = emailFor();
  const session = await localSession(app, email);
  const salt = '12'.repeat(16);
  const encoded = scryptSync('password123', salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  const legacy = `scrypt:${salt}:${encoded}`;
  await db.query('UPDATE learning.learning_local_credentials SET password_hash=$2 WHERE user_id=$1', [session.user.id, legacy]);
  await request(app).post('/api/v2/auth/login').send({ email, password: 'wrong-password' }).expect(401);
  assert.equal((await db.query('SELECT password_hash FROM learning.learning_local_credentials WHERE user_id=$1', [session.user.id])).rows[0].password_hash, legacy);
  await request(app).post('/api/v2/auth/login').send({ email, password: 'password123' }).expect(200);
  const upgraded = (await db.query('SELECT password_hash FROM learning.learning_local_credentials WHERE user_id=$1', [session.user.id])).rows[0].password_hash;
  assert.match(upgraded, /^\$2b\$12\$/);
  assert.equal(await bcrypt.compare('password123', upgraded), true);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(session)).expect(200);
});

test('JWT verification rejects tampering, expiry, wrong issuer/audience, wrong algorithm and invalid subjects', async () => {
  const userId = randomUUID(), sessionId = randomUUID();
  const session = await signAccessToken({ userId, sessionId }, config);
  assert.deepEqual(await verifyAccessJwt(session.accessToken, config), { userId, sessionId });
  const parts = session.accessToken.split('.');
  parts[1] = Buffer.from(JSON.stringify({ sub: randomUUID() })).toString('base64url');
  await assert.rejects(verifyAccessJwt(parts.join('.'), config), { status: 401 });
  await assert.rejects(verifyAccessJwt(session.accessToken, config, Date.now() + 16 * 60 * 1000), { status: 401 });
  await assert.rejects(verifyAccessJwt(session.accessToken, { ...config, JWT_AUDIENCE: 'other' }), { status: 401 });
  await assert.rejects(verifyAccessJwt(session.accessToken, { ...config, JWT_ISSUER: 'other' }), { status: 401 });
  const invalidSubject = await signAccessToken({ userId: 'invalid', sessionId }, config);
  await assert.rejects(verifyAccessJwt(invalidSubject.accessToken, config), { status: 401 });
  const wrongAlg = jwt.sign({ sid: sessionId }, Buffer.from(config.JWT_SECRET), { algorithm: 'HS384',
    subject: userId, issuer: config.JWT_ISSUER, audience: config.JWT_AUDIENCE, expiresIn: '15m' });
  await assert.rejects(verifyAccessJwt(wrongAlg, config), { status: 401 });
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: userId, sid: sessionId, iat: now, exp: now + 900 };
  for (const omitted of ['sub', 'sid', 'iat', 'exp']) {
    const payload = { ...claims };
    delete payload[omitted];
    const token = jwt.sign(payload, config.JWT_SECRET, { algorithm: 'HS256',
      issuer: config.JWT_ISSUER, audience: config.JWT_AUDIENCE, noTimestamp: omitted === 'iat' });
    await assert.rejects(verifyAccessJwt(token, config), { status: 401 });
  }
  assert.throws(() => parseEnv({ JWT_SECRET: 'short' }), /JWT_SECRET/);
  assert.throws(() => parseEnv({ NODE_ENV: 'production', GOOGLE_REDIRECT_URI: 'http://localhost/callback' }), /GOOGLE_REDIRECT_URI/);
});

test('Google verifier checks real RSA signatures, issuer, audience, expiry, email verification and nonce without network', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  let requests = 0;
  const client = new OAuth2Client({ useAuthRequestParameters: false, transporter: { async request() {
    requests++;
    return { data: { 'test-key': pem }, headers: new Headers({ 'cache-control': 'max-age=3600' }) };
  } } });
  const provider = createGoogleProvider(config, { client });
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: 'google-subject', email: 'learner@example.com', email_verified: true,
    iss: 'https://accounts.google.com', aud: config.GOOGLE_CLIENT_ID, iat: now, exp: now + 3600, nonce: 'test-nonce' };
  const sign = (overrides = {}, key = privateKey) => jwt.sign({ ...claims, ...overrides }, key,
    { algorithm: 'RS256', keyid: 'test-key' });
  const external = await provider.verifyIdToken(await sign(), 'test-nonce');
  assert.equal(external.subject, 'google-subject');
  assert.equal(external.emailAuthoritative, false);
  const gmail = await provider.verifyIdToken(await sign({ email: 'Learner@GMAIL.COM' }));
  assert.equal(gmail.email, 'learner@gmail.com');
  assert.equal(gmail.emailAuthoritative, true);
  const workspace = await provider.verifyIdToken(await sign({ hd: 'example.com' }));
  assert.equal(workspace.emailAuthoritative, true);
  for (const overrides of [{ aud: 'other-client' }, { iss: 'https://attacker.example' }, { exp: now - 1 }, { email_verified: false }, { iat: now + 120 }]) {
    await assert.rejects(provider.verifyIdToken(await sign(overrides)), { status: 401 });
  }
  await assert.rejects(provider.verifyIdToken(await sign(), 'different-nonce'), { status: 401 });
  const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  await assert.rejects(provider.verifyIdToken(await sign({}, otherKey)), { status: 401 });
  await assert.rejects(provider.verifyIdToken('malformed'), { status: 401 });
  assert.equal(requests, 1);
  const unavailable = createGoogleProvider(config, { client: new OAuth2Client({ useAuthRequestParameters: false, transporter: {
    async request() { throw new Error('network unavailable'); },
  } }) });
  await assert.rejects(unavailable.verifyIdToken(await sign()), { status: 503 });
});
