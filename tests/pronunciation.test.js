import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
const schema = (value, name = 'PronunciationMedia') =>
  assert.ok(z.fromJSONSchema(dataSchemas[name]).safeParse(value).success, name);
const add = async (table, values) =>
  (
    await db.query(
      `INSERT INTO learning.${table} (${Object.keys(values).join(',')})
      VALUES (${Object.keys(values)
        .map((_, i) => `$${i + 1}`)
        .join(',')}) RETURNING *`,
      Object.values(values),
    )
  ).rows[0];

// Lessons with pronunciation tasks: `main` (enabled), `disabled` (course turns the feature off).
const fixture = {};
async function seedLessons() {
  const importOf = (status) =>
    add('learning_content_imports', {
      manifest_key: `pronunciation-tests-${status}`,
      manifest_hash: (status === 'approved' ? 'a' : 'b').repeat(64),
      authored_by: users.learner,
      ...(status === 'approved' ? { reviewed_by: users.other, reviewed_at: new Date() } : {}),
      status,
      source_references: '[]',
    });
  const approved = await importOf('approved');
  const draft = await importOf('draft');
  await add('learning_languages', {
    code: 'en',
    name: 'English',
    capabilities: JSON.stringify({ features: { speaking: true, pronunciation: true } }),
  });
  const curriculum = await add('learning_curriculum_versions', {
    language_code: 'en',
    framework_code: 'supplementary',
    edition: 'test',
    source_url: 'https://example.invalid/pronunciation-tests',
    retrieved_on: '2026-10-26',
    source_hash: 'c'.repeat(64),
  });
  async function lessonWithTasks(slug, featureFlags, taskImports) {
    const course = await add('learning_courses', {
      curriculum_id: curriculum.id,
      language_code: 'en',
      slug,
      title: slug,
      status: 'published',
      feature_flags: JSON.stringify(featureFlags),
    });
    const unit = await add('learning_units', { course_id: course.id, title: 'Unit', position: 1 });
    for (const name of ['learner', 'other']) {
      await add('learning_enrollments', { user_id: users[name], course_id: course.id });
    }
    const lesson = await add('learning_lessons', {
      course_id: course.id,
      unit_id: unit.id,
      language_code: 'en',
      stable_key: slug,
      revision: 1,
      title: 'Pronunciation',
      skill: 'speaking',
      position: 1,
      estimated_minutes: 5,
      import_id: approved.id,
      content: JSON.stringify({ stimuli: [] }),
    });
    const tasks = [];
    for (const [i, importId] of taskImports.entries()) {
      const exercise = await add('learning_exercises', {
        lesson_id: lesson.id,
        course_id: course.id,
        language_code: 'en',
        type: 'speaking',
        skill: 'speaking',
        difficulty: 'basic',
        prompt: `Read sentence ${i + 1}`,
        estimated_minutes: 1,
        position: i + 1,
      });
      tasks.push(
        await add('learning_pronunciation_tasks', {
          exercise_id: exercise.id,
          course_id: course.id,
          language_code: 'en',
          reference_text: `Sentence number ${i + 1}.`,
          sample_audio: `https://example.invalid/audio/${i + 1}.m4a`,
          rubric_version: 'v1',
          import_id: importId,
        }),
      );
    }
    // Publish last: published lessons freeze their exercises.
    await db.query(`UPDATE learning.learning_lessons SET status = 'published', published_at = now() WHERE id = $1`, [
      lesson.id,
    ]);
    return { course, lesson, tasks };
  }
  fixture.main = await lessonWithTasks('pronunciation-main', {}, [approved.id, approved.id, draft.id]);
  fixture.disabled = await lessonWithTasks('pronunciation-off', { pronunciation: false }, [approved.id]);
}

// A media row that passed /complete, ready to submit.
async function readyMedia(token = 'learner') {
  const media = (await call('post', '/media', upload(), token).expect(201)).body.data;
  objects.set((await storedRow(media.id)).storageKey, { sizeBytes: 4096, contentType: 'audio/mp4' });
  await call('post', `/media/${media.id}/complete`, undefined, token).expect(200);
  return media.id;
}
const attemptBody = (taskId, mediaId, clientRequestId = `attempt-${Math.random()}`) => ({
  taskId,
  mediaId,
  clientRequestId,
});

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
  await seedLessons();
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

test('listTasks returns approved tasks of an accessible lesson in exercise order with cursor paging', async () => {
  const { lesson, tasks } = fixture.main;
  const all = (await call('get', `/tasks?lessonId=${lesson.id}`).expect(200)).body.data;
  // The third task belongs to a draft import and stays hidden.
  assert.deepEqual(
    all.items.map((task) => task.id),
    [tasks[0].id, tasks[1].id],
  );
  assert.equal(all.nextCursor, null);
  all.items.forEach((task) => schema(task, 'PronunciationTask'));
  assert.deepEqual(all.items[0], {
    id: tasks[0].id,
    exerciseId: tasks[0].exercise_id,
    lessonId: lesson.id,
    courseId: fixture.main.course.id,
    languageCode: 'en',
    referenceText: 'Sentence number 1.',
    sampleAudioUrl: 'https://example.invalid/audio/1.m4a',
  });

  const first = (await call('get', `/tasks?lessonId=${lesson.id}&limit=1`).expect(200)).body.data;
  assert.deepEqual(
    first.items.map((task) => task.id),
    [tasks[0].id],
  );
  assert.ok(first.nextCursor);
  const second = (await call('get', `/tasks?lessonId=${lesson.id}&limit=1&cursor=${first.nextCursor}`).expect(200)).body
    .data;
  assert.deepEqual(
    second.items.map((task) => task.id),
    [tasks[1].id],
  );
  assert.equal(second.nextCursor, null);

  const invalid = await call('get', `/tasks?lessonId=${lesson.id}&cursor=not-a-cursor`).expect(422);
  assert.equal(invalid.body.error.details[0].field, 'query.cursor');
  await call('get', `/tasks?lessonId=${lesson.id}`, undefined, 'busy').expect(403);
  await call('get', `/tasks?lessonId=${fixture.disabled.lesson.id}`).expect(403);
  await call('get', `/tasks?lessonId=${randomUUID()}`).expect(404);
});

test('getTask hides unapproved tasks and checks lesson access', async () => {
  const { tasks } = fixture.main;
  const task = (await call('get', `/tasks/${tasks[1].id}`).expect(200)).body.data;
  schema(task, 'PronunciationTask');
  assert.equal(task.referenceText, 'Sentence number 2.');
  await call('get', `/tasks/${tasks[2].id}`).expect(404);
  await call('get', `/tasks/${randomUUID()}`).expect(404);
  await call('get', `/tasks/${tasks[0].id}`, undefined, 'busy').expect(403);
  await call('get', `/tasks/${fixture.disabled.tasks[0].id}`).expect(403);
});

test('createAttempt queues a pending attempt for a ready recording without inventing a score', async () => {
  const { tasks, course } = fixture.main;
  const mediaId = await readyMedia();
  const body = attemptBody(tasks[0].id, mediaId, 'attempt-first');
  const attempt = (await call('post', '/attempts', body).expect(202)).body.data;
  schema(attempt, 'PronunciationAttempt');
  assert.equal(attempt.status, 'pending');
  assert.equal(attempt.mediaId, mediaId);
  for (const field of ['transcript', 'score', 'metrics', 'wordFeedback', 'errorCode', 'completedAt']) {
    assert.equal(attempt[field], null, field);
  }
  fixture.firstAttempt = attempt;

  // Same clientRequestId: same attempt; different payload: conflict.
  assert.equal((await call('post', '/attempts', body).expect(202)).body.data.id, attempt.id);
  const spare = await readyMedia();
  await call('post', '/attempts', { ...body, mediaId: spare }).expect(409);

  const reused = await call('post', '/attempts', attemptBody(tasks[1].id, mediaId)).expect(409);
  assert.match(reused.body.error.message, /already submitted/);
  const pending = (await call('post', '/media', upload()).expect(201)).body.data.id;
  const notReady = await call('post', '/attempts', attemptBody(tasks[0].id, pending)).expect(409);
  assert.match(notReady.body.error.message, /not ready/);
  await call('post', '/attempts', attemptBody(tasks[0].id, await readyMedia('other'))).expect(404);
  const expired = await readyMedia();
  await db.query(
    `UPDATE learning.learning_media_objects
    SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = $1`,
    [expired],
  );
  assert.match(
    (await call('post', '/attempts', attemptBody(tasks[0].id, expired)).expect(409)).body.error.message,
    /expired/,
  );
  await call('post', '/attempts', attemptBody(tasks[2].id, spare)).expect(404);
  await call('post', '/attempts', attemptBody(fixture.disabled.tasks[0].id, spare)).expect(403);
  await call('post', '/attempts', attemptBody(tasks[0].id, randomUUID()), 'busy').expect(403);

  const { rows } = await db.query(
    `SELECT payload_hash AS "payloadHash", course_id AS "courseId", next_attempt_at AS "nextAttemptAt", retry_count AS "retryCount"
    FROM learning.learning_pronunciation_attempts WHERE user_id = $1`,
    [users.learner],
  );
  // Every rejected request rolled back: only the first attempt exists.
  assert.equal(rows.length, 1);
  assert.match(rows[0].payloadHash, /^[a-f0-9]{64}$/);
  assert.equal(rows[0].courseId, course.id);
  assert.ok(rows[0].nextAttemptAt);
  assert.equal(rows[0].retryCount, 0);
});

test('getAttempt and listAttempts only show the owner history, newest first', async () => {
  const [first, second] = fixture.main.tasks;
  const middle = (await call('post', '/attempts', attemptBody(second.id, await readyMedia())).expect(202)).body.data;
  const latest = (await call('post', '/attempts', attemptBody(first.id, await readyMedia())).expect(202)).body.data;
  const oldest = fixture.firstAttempt;

  assert.deepEqual((await call('get', `/attempts/${middle.id}`).expect(200)).body.data, middle);
  await call('get', `/attempts/${middle.id}`, undefined, 'other').expect(404);
  await call('get', `/attempts/${randomUUID()}`).expect(404);

  const history = (await call('get', '/attempts').expect(200)).body.data;
  assert.deepEqual(
    history.items.map((attempt) => attempt.id),
    [latest.id, middle.id, oldest.id],
  );
  history.items.forEach((attempt) => schema(attempt, 'PronunciationAttempt'));
  const byTask = (await call('get', `/attempts?taskId=${first.id}`).expect(200)).body.data;
  assert.deepEqual(
    byTask.items.map((attempt) => attempt.id),
    [latest.id, oldest.id],
  );

  const page1 = (await call('get', '/attempts?limit=2').expect(200)).body.data;
  assert.deepEqual(
    page1.items.map((attempt) => attempt.id),
    [latest.id, middle.id],
  );
  const page2 = (await call('get', `/attempts?limit=2&cursor=${page1.nextCursor}`).expect(200)).body.data;
  assert.deepEqual(
    page2.items.map((attempt) => attempt.id),
    [oldest.id],
  );
  assert.equal(page2.nextCursor, null);
  // A cursor pointing at another user's (or no) attempt is rejected.
  const foreign = Buffer.from(JSON.stringify({ i: randomUUID() })).toString('base64url');
  await call('get', `/attempts?cursor=${foreign}`).expect(422);
  assert.deepEqual((await call('get', '/attempts', undefined, 'other').expect(200)).body.data.items, []);
});
