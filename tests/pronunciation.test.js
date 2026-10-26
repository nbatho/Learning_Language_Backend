import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createStorage } from '../src/integrations/storage.js';
import { dataSchemas } from '../src/routes/contracts.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

let db, pool, app;
const users = {};
const config = parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 5000 });

// In-memory stand-in for Supabase Storage: tests "upload" by writing into `objects`.
const objects = new Map();
const removed = [];
let signatures = 0;
const storage = {
  requireConfigured() {},
  async createUploadUrl(key) {
    signatures += 1;
    return { url: `https://storage.test/upload/${key}?token=t${signatures}` };
  },
  async getObject(key) {
    return objects.get(key) ?? null;
  },
  async remove(key) {
    removed.push(key);
    objects.delete(key);
  },
};

const call = (method, path, body, token = 'learner', target = app) => {
  const req = request(target)[method](`/api/v2/pronunciation${path}`).set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.send(body);
};
const upload = (overrides = {}) => ({
  contentType: 'audio/mp4',
  sizeBytes: 4096,
  durationMs: 3200,
  consent: true,
  clientRequestId: `upload-${Math.random()}`,
  ...overrides,
});
const storedRow = async (id) =>
  (
    await db.query(
      `SELECT storage_key AS "storageKey", status, consented_at AS "consentedAt",
        extract(epoch FROM expires_at - created_at)::integer AS "lifetimeSeconds"
      FROM learning.learning_media_objects WHERE id = $1`,
      [id],
    )
  ).rows[0];
const schema = (value) => assert.ok(z.fromJSONSchema(dataSchemas.PronunciationMedia).safeParse(value).success);

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  let pending = Promise.resolve();
  pool = {
    query: (...args) => db.query(...args),
    async connect() {
      let release;
      const next = new Promise((resolve) => {
        release = resolve;
      });
      const previous = pending;
      pending = previous.then(() => next);
      await previous;
      return { query: (...args) => db.query(...args), release };
    },
  };
  for (const name of ['learner', 'other', 'busy']) {
    users[name] = (
      await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ($1) RETURNING id`, [name])
    ).rows[0].id;
  }
  app = createApp({
    pool,
    config,
    storage,
    verifyAccessToken: async (token) => ({ id: users[token], roles: ['learner'] }),
  });
});
after(async () => {
  await db?.close();
});

test('createMedia stores a 24-hour pending upload with consent and is idempotent per clientRequestId', async () => {
  const body = upload({ clientRequestId: 'first-upload' });
  const created = await call('post', '/media', body).expect(201);
  const media = created.body.data;
  schema(media);
  assert.equal(media.status, 'pending');
  assert.match(media.uploadUrl, /\?token=/);
  const row = await storedRow(media.id);
  assert.equal(row.status, 'pending');
  assert.ok(row.consentedAt);
  assert.equal(row.lifetimeSeconds, 24 * 3600);
  assert.equal(row.storageKey, `${users.learner}/${media.id}.m4a`);

  // Retrying returns the same media with a freshly signed URL.
  const retried = await call('post', '/media', body).expect(201);
  assert.equal(retried.body.data.id, media.id);
  assert.notEqual(retried.body.data.uploadUrl, media.uploadUrl);
  const conflict = await call('post', '/media', { ...body, sizeBytes: 5000 }).expect(409);
  assert.equal(conflict.body.error.code, 'CONFLICT');

  await call('post', '/media', upload({ consent: false })).expect(422);
  await call('post', '/media', upload({ contentType: 'audio/wav' })).expect(422);
  const aac = await call('post', '/media', upload({ contentType: 'audio/aac' })).expect(201);
  assert.match((await storedRow(aac.body.data.id)).storageKey, /\.aac$/);
});

test('completeMedia marks a matching upload ready and rejects a mismatched one', async () => {
  const media = (await call('post', '/media', upload()).expect(201)).body.data;
  const { storageKey } = await storedRow(media.id);

  const early = await call('post', `/media/${media.id}/complete`).expect(409);
  assert.match(early.body.error.message, /not been uploaded/);
  assert.equal((await storedRow(media.id)).status, 'pending');

  objects.set(storageKey, { sizeBytes: 4096, contentType: 'audio/mp4' });
  const ready = (await call('post', `/media/${media.id}/complete`).expect(200)).body.data;
  schema(ready);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.uploadUrl, null);
  // Completing twice keeps the result.
  assert.equal((await call('post', `/media/${media.id}/complete`).expect(200)).body.data.status, 'ready');

  const wrong = (await call('post', '/media', upload()).expect(201)).body.data;
  const wrongKey = (await storedRow(wrong.id)).storageKey;
  objects.set(wrongKey, { sizeBytes: 999, contentType: 'audio/mp4' });
  assert.equal((await call('post', `/media/${wrong.id}/complete`).expect(200)).body.data.status, 'rejected');
  assert.ok(removed.includes(wrongKey));
  assert.equal(objects.has(wrongKey), false);
});

test('completeMedia hides other users uploads and refuses expired ones', async () => {
  const media = (await call('post', '/media', upload()).expect(201)).body.data;
  await call('post', `/media/${media.id}/complete`, undefined, 'other').expect(404);

  await db.query(
    `UPDATE learning.learning_media_objects
    SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = $1`,
    [media.id],
  );
  objects.set((await storedRow(media.id)).storageKey, { sizeBytes: 4096, contentType: 'audio/mp4' });
  const expired = await call('post', `/media/${media.id}/complete`).expect(409);
  assert.match(expired.body.error.message, /expired/);
});

test('createMedia limits pending uploads per user', async () => {
  for (let i = 0; i < 10; i += 1) await call('post', '/media', upload(), 'busy').expect(201);
  const limited = await call('post', '/media', upload(), 'busy').expect(429);
  assert.equal(limited.body.error.code, 'TOO_MANY_REQUESTS');
  // Other users are not affected.
  await call('post', '/media', upload(), 'other').expect(201);
});

test('createMedia answers 503 without writing a row when Storage is not configured', async () => {
  const unconfigured = createApp({
    pool,
    config,
    verifyAccessToken: async () => ({ id: users.other, roles: ['learner'] }),
  });
  const beforeCount = (await db.query('SELECT count(*)::integer AS n FROM learning.learning_media_objects')).rows[0].n;
  const response = await call('post', '/media', upload(), 'other', unconfigured).expect(503);
  assert.equal(response.body.error.code, 'SERVICE_UNAVAILABLE');
  const afterCount = (await db.query('SELECT count(*)::integer AS n FROM learning.learning_media_objects')).rows[0].n;
  assert.equal(afterCount, beforeCount);
});

test('Supabase Storage adapter calls the REST endpoints with the service key', async () => {
  const calls = [];
  let reply;
  const fetch = async (url, options) => {
    calls.push({ url, ...options });
    return reply();
  };
  const json = (status, body) => () => new Response(JSON.stringify(body), { status });
  const adapter = createStorage(
    {
      SUPABASE_URL: 'https://demo.supabase.co/',
      SUPABASE_SERVICE_ROLE_KEY: 'service-key',
      PRONUNCIATION_BUCKET: 'pronunciation-audio',
    },
    { fetch },
  );

  reply = json(200, { url: '/object/upload/sign/pronunciation-audio/u1/m1.m4a?token=abc' });
  const { url } = await adapter.createUploadUrl('u1/m1.m4a');
  assert.equal(url, 'https://demo.supabase.co/storage/v1/object/upload/sign/pronunciation-audio/u1/m1.m4a?token=abc');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://demo.supabase.co/storage/v1/object/upload/sign/pronunciation-audio/u1/m1.m4a');
  assert.equal(calls[0].headers.Authorization, 'Bearer service-key');
  assert.equal(calls[0].headers.apikey, 'service-key');

  reply = json(200, { size: 4096, content_type: 'audio/mp4; codecs=mp4a' });
  assert.deepEqual(await adapter.getObject('u1/m1.m4a'), { sizeBytes: 4096, contentType: 'audio/mp4' });
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].url, 'https://demo.supabase.co/storage/v1/object/info/pronunciation-audio/u1/m1.m4a');
  reply = json(200, { metadata: { size: 10, mimetype: 'audio/aac' } });
  assert.deepEqual(await adapter.getObject('u1/m1.m4a'), { sizeBytes: 10, contentType: 'audio/aac' });
  reply = json(400, { statusCode: '404', error: 'not_found' });
  assert.equal(await adapter.getObject('u1/missing.m4a'), null);

  reply = json(200, []);
  await adapter.remove('u1/m1.m4a');
  const removal = calls.at(-1);
  assert.equal(removal.method, 'DELETE');
  assert.equal(removal.url, 'https://demo.supabase.co/storage/v1/object/pronunciation-audio');
  assert.deepEqual(JSON.parse(removal.body), { prefixes: ['u1/m1.m4a'] });

  reply = json(500, {});
  await assert.rejects(adapter.getObject('u1/m1.m4a'), { status: 503 });
  reply = () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(adapter.createUploadUrl('u1/m1.m4a'), { status: 503 });
  assert.throws(() => createStorage({ PRONUNCIATION_BUCKET: 'b' }).requireConfigured(), { status: 503 });
  assert.throws(() => parseEnv({ SUPABASE_URL: 'http://demo.supabase.co' }), /SUPABASE_URL must use HTTPS/);
  assert.throws(() => parseEnv({ SUPABASE_URL: 'https://demo.supabase.co/rest/v1/' }), /project URL only/);
  assert.equal(parseEnv({ SUPABASE_URL: 'https://demo.supabase.co/' }).SUPABASE_URL, 'https://demo.supabase.co/');
});
