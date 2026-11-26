import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { AppError } from '../src/shared/errors/app-error.js';
import { createGoogleProvider } from '../src/integrations/auth-providers.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

const config = parseEnv({ NODE_ENV: 'test', JWT_SECRET: 'test-only-secret-'.repeat(4),
  AUTH_RATE_LIMIT_MAX: 1000, RATE_LIMIT_MAX: 1000 });
let db, pool;
const emails = new Map();
const identities = new Map();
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
};
const makeApp = () => createApp({ config, pool, google, mailer, healthRepository: { checkDatabase: async () => {} } });
const emailFor = () => `${randomUUID()}@example.com`;
const bearer = (session) => `Bearer ${session.accessToken}`;
const googleToken = (subject, email = emailFor()) => {
  const token = randomUUID();
  identities.set(token, { subject, email, displayName: 'Google learner' });
  return token;
};

async function register(app, email = emailFor(), password = 'password123') {
  await request(app).post('/api/v2/auth/register').send({ email, password, displayName: 'Learner' }).expect(201);
  await request(app).post('/api/v2/auth/otp/verify').send({ email, code: emails.get(email).code }).expect(200);
  return email;
}
const login = async (app, email, password = 'password123') =>
  (await request(app).post('/api/v2/auth/login').send({ email, password }).expect(200)).body.data;
const registerDevice = async (app, session) =>
  (await request(app).post('/api/v2/notifications/devices').set('Authorization', bearer(session))
    .send({ installationId: randomUUID(), platform: 'android', pushToken: randomUUID() }).expect(200)).body.data.id;
const deviceEnabled = async (id) =>
  (await db.query('SELECT enabled FROM learning.learning_device_tokens WHERE id = $1', [id])).rows[0].enabled;

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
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

test('TRUST_PROXY accepts a hop count or addresses and refuses true', () => {
  assert.equal(parseEnv({}).TRUST_PROXY, false);
  assert.equal(parseEnv({ TRUST_PROXY: 'false' }).TRUST_PROXY, false);
  assert.equal(parseEnv({ TRUST_PROXY: '1' }).TRUST_PROXY, 1);
  assert.deepEqual(parseEnv({ TRUST_PROXY: 'loopback, 10.0.0.0/8' }).TRUST_PROXY, ['loopback', '10.0.0.0/8']);
  assert.throws(() => parseEnv({ TRUST_PROXY: 'true' }), /TRUST_PROXY/);
});

test('with TRUST_PROXY the rate limit counts clients by forwarded address, not the proxy', async () => {
  const limited = (trust) => createApp({ config: { ...config, RATE_LIMIT_MAX: 1, TRUST_PROXY: trust }, pool,
    google, mailer, healthRepository: { checkDatabase: async () => {} } });
  const proxied = limited(1);
  await request(proxied).get('/api/v2/courses/languages').set('X-Forwarded-For', '203.0.113.1').expect(401);
  await request(proxied).get('/api/v2/courses/languages').set('X-Forwarded-For', '203.0.113.2').expect(401);
  await request(proxied).get('/api/v2/courses/languages').set('X-Forwarded-For', '203.0.113.1').expect(429);
  const direct = limited(false);
  await request(direct).get('/api/v2/courses/languages').set('X-Forwarded-For', '203.0.113.1').expect(401);
  await request(direct).get('/api/v2/courses/languages').set('X-Forwarded-For', '203.0.113.2').expect(429);
});

test('changing the password keeps this session, signs out the others and voids reset links', async () => {
  const app = makeApp();
  const email = await register(app);
  const current = await login(app, email);
  const other = await login(app, email);
  const currentDevice = await registerDevice(app, current);
  const otherDevice = await registerDevice(app, other);
  await request(app).post('/api/v2/auth/password/reset-request').send({ email }).expect(200);
  const resetToken = emails.get(email).token;
  const change = (session, body) =>
    request(app).post('/api/v2/auth/password/change').set('Authorization', bearer(session)).send(body);

  await request(app).post('/api/v2/auth/password/change').send({ currentPassword: 'password123', newPassword: 'newpassword1' }).expect(401);
  await change(current, { currentPassword: 'password123', newPassword: 'short' }).expect(422);
  await change(current, { currentPassword: 'password123', newPassword: 'password123' }).expect(422);
  const wrong = await change(current, { currentPassword: 'wrong-password', newPassword: 'newpassword1' }).expect(403);
  assert.equal(wrong.body.error.code, 'FORBIDDEN');
  await change(current, { currentPassword: 'password123', newPassword: 'newpassword1' }).expect(200);

  await request(app).get('/api/v2/users/me').set('Authorization', bearer(current)).expect(200);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(other)).expect(401);
  await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: other.refreshToken }).expect(401);
  assert.equal(await deviceEnabled(currentDevice), true);
  assert.equal(await deviceEnabled(otherDevice), false);
  await request(app).post('/api/v2/auth/password/reset').send({ token: resetToken, newPassword: 'hijacked123' }).expect(401);
  await request(app).post('/api/v2/auth/login').send({ email, password: 'password123' }).expect(401);
  await login(app, email, 'newpassword1');

  const googleOnly = (await request(app).post('/api/v2/auth/google')
    .send({ idToken: googleToken(randomUUID()) }).expect(200)).body.data;
  await change(googleOnly, { currentPassword: 'password123', newPassword: 'newpassword1' }).expect(409);
});

test('logout-all revokes every session and device of the user only', async () => {
  const app = makeApp();
  const email = await register(app);
  const first = await login(app, email);
  const second = await login(app, email);
  const devices = [await registerDevice(app, first), await registerDevice(app, second)];
  const stranger = await login(app, await register(app));
  await request(app).post('/api/v2/auth/logout-all').expect(401);
  await request(app).post('/api/v2/auth/logout-all').set('Authorization', bearer(first)).expect(200);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(first)).expect(401);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(second)).expect(401);
  await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: second.refreshToken }).expect(401);
  for (const id of devices) assert.equal(await deviceEnabled(id), false);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(stranger)).expect(200);
  await login(app, email);
});

test('deleting a password account needs the password, removes personal data and frees the email', async () => {
  const app = makeApp();
  const email = await register(app);
  const session = await login(app, email);
  const device = await registerDevice(app, session);
  const remove = (body) => request(app).delete('/api/v2/users/me').set('Authorization', bearer(session)).send(body);

  await request(app).delete('/api/v2/users/me').send({ password: 'password123' }).expect(401);
  await remove({}).expect(422);
  await remove({ password: 'wrong-password' }).expect(403);
  await remove({ idToken: googleToken(randomUUID()) }).expect(403);
  await remove({ password: 'password123' }).expect(200);

  const user = (await db.query(
    `SELECT status, email, display_name, notification_preferences->>'enabled' AS notify
    FROM learning.learning_users WHERE id = $1`, [session.user.id])).rows[0];
  assert.deepEqual(user, { status: 'deleted', email: null, display_name: 'Deleted user', notify: 'false' });
  for (const table of ['learning_local_credentials', 'learning_user_identities', 'learning_auth_challenges', 'learning_user_roles']) {
    const { rows } = await db.query(`SELECT 1 FROM learning.${table} WHERE user_id = $1`, [session.user.id]);
    assert.equal(rows.length, 0, table);
  }
  const audit = await db.query(
    "SELECT metadata FROM learning.learning_audit_events WHERE action = 'user.deleted' AND entity_id = $1", [session.user.id]);
  assert.deepEqual(audit.rows, [{ metadata: {} }]);
  assert.equal(await deviceEnabled(device), false);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(session)).expect(401);
  await request(app).post('/api/v2/auth/token/refresh').send({ refreshToken: session.refreshToken }).expect(401);
  await request(app).post('/api/v2/auth/login').send({ email, password: 'password123' }).expect(401);

  // The email can sign up again as a new, unrelated account.
  await register(app, email);
  const again = await login(app, email);
  assert.notEqual(again.user.id, session.user.id);
});

test('deleting a Google account needs a fresh token of the linked Google account', async () => {
  const app = makeApp();
  const subject = randomUUID();
  const session = (await request(app).post('/api/v2/auth/google').send({ idToken: googleToken(subject) }).expect(200)).body.data;
  const remove = (body) => request(app).delete('/api/v2/users/me').set('Authorization', bearer(session)).send(body);
  await remove({ password: 'password123' }).expect(403);
  await remove({ idToken: googleToken(randomUUID()) }).expect(403);
  await remove({ idToken: 'not-a-google-token' }).expect(401);
  await remove({ idToken: googleToken(subject) }).expect(200);
  await request(app).get('/api/v2/users/me').set('Authorization', bearer(session)).expect(401);
  const fresh = (await request(app).post('/api/v2/auth/google').send({ idToken: googleToken(subject) }).expect(200)).body.data;
  assert.notEqual(fresh.user.id, session.user.id);
  assert.equal(fresh.user.displayName, 'Google learner');
});
