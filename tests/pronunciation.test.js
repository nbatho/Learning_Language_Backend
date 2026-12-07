import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createStorage } from '../src/integrations/storage.js';
import { createPronunciationGrader, GraderError } from '../src/integrations/pronunciation-grader.js';
import { runPronunciationWorkerOnce } from '../src/jobs/pronunciation-worker.js';
import { runMediaCleanupOnce } from '../src/jobs/media-cleanup.js';
import * as pronunciation from '../src/modules/pronunciation/pronunciation.service.js';
import { dataSchemas } from '../src/routes/contracts.js';
import { requestUuid } from '../src/shared/idempotency.js';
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
  async download(key) {
    return objects.has(key) ? Buffer.from(`audio:${key}`) : null;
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
  contentType: 'audio/wav',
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
  objects.set((await storedRow(media.id)).storageKey, { sizeBytes: 4096, contentType: 'audio/wav' });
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
  assert.equal(row.storageKey, `${users.learner}/${media.id}.wav`);

  // Retrying returns the same media with a freshly signed URL.
  const retried = await call('post', '/media', body).expect(201);
  assert.equal(retried.body.data.id, media.id);
  assert.notEqual(retried.body.data.uploadUrl, media.uploadUrl);
  const conflict = await call('post', '/media', { ...body, sizeBytes: 5000 }).expect(409);
  assert.equal(conflict.body.error.code, 'CONFLICT');

  await call('post', '/media', upload({ consent: false })).expect(422);
  // The grader takes WAV PCM only, at most 30 seconds.
  await call('post', '/media', upload({ contentType: 'audio/mp4' })).expect(422);
  await call('post', '/media', upload({ durationMs: 30001 })).expect(422);
});

test('completeMedia marks a matching upload ready and rejects a mismatched one', async () => {
  const media = (await call('post', '/media', upload()).expect(201)).body.data;
  const { storageKey } = await storedRow(media.id);

  const early = await call('post', `/media/${media.id}/complete`).expect(409);
  assert.match(early.body.error.message, /not been uploaded/);
  assert.equal((await storedRow(media.id)).status, 'pending');

  objects.set(storageKey, { sizeBytes: 4096, contentType: 'audio/wav' });
  const ready = (await call('post', `/media/${media.id}/complete`).expect(200)).body.data;
  schema(ready);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.uploadUrl, null);
  // Completing twice keeps the result.
  assert.equal((await call('post', `/media/${media.id}/complete`).expect(200)).body.data.status, 'ready');

  const wrong = (await call('post', '/media', upload()).expect(201)).body.data;
  const wrongKey = (await storedRow(wrong.id)).storageKey;
  objects.set(wrongKey, { sizeBytes: 999, contentType: 'audio/wav' });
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
  objects.set((await storedRow(media.id)).storageKey, { sizeBytes: 4096, contentType: 'audio/wav' });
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
  const devCursor = (
    await call('get', `/tasks?lessonId=${lesson.id}&limit=1&cursor=${tasks[0].id.toUpperCase()}`).expect(200)
  ).body.data;
  assert.deepEqual(devCursor, second);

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

test('pronunciation keeps dev skill restrictions when pronunciation itself is enabled', async () => {
  const { course, lesson, tasks } = fixture.main;
  const mediaId = await readyMedia();
  await db.query(`UPDATE learning.learning_courses SET feature_flags = '{"speaking":false}' WHERE id = $1`, [
    course.id,
  ]);
  try {
    const page = (await call('get', `/tasks?lessonId=${lesson.id}`).expect(200)).body.data;
    assert.deepEqual(page.items, []);
    await call('get', `/tasks/${tasks[0].id}`).expect(403);
    await call('post', '/attempts', attemptBody(tasks[0].id, mediaId)).expect(403);
    const attempts = await db.query('SELECT id FROM learning.learning_pronunciation_attempts WHERE media_id = $1', [
      mediaId,
    ]);
    assert.equal(attempts.rows.length, 0);
  } finally {
    await db.query("UPDATE learning.learning_courses SET feature_flags = '{}' WHERE id = $1", [course.id]);
  }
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
  const storedRequest = (
    await db.query('SELECT client_request_id FROM learning.learning_pronunciation_attempts WHERE id = $1', [attempt.id])
  ).rows[0];
  assert.equal(storedRequest.client_request_id, requestUuid('pronunciation:pronunciation.attempt:attempt-first'));
  // A recording submitted before the merge on hung must replay as well.
  await db.query('UPDATE learning.learning_pronunciation_attempts SET client_request_id = $2 WHERE id = $1', [
    attempt.id,
    requestUuid('pronunciation:attempt:attempt-first'),
  ]);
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
  const devPage2 = (await call('get', `/attempts?limit=2&cursor=${middle.id.toUpperCase()}`).expect(200)).body.data;
  assert.deepEqual(devPage2, page2);
  // A cursor pointing at another user's (or no) attempt is rejected.
  const foreign = Buffer.from(JSON.stringify({ i: randomUUID() })).toString('base64url');
  await call('get', `/attempts?cursor=${foreign}`).expect(422);
  assert.deepEqual((await call('get', '/attempts', undefined, 'other').expect(200)).body.data.items, []);
});

// --- Grading worker. The fake grader stands in for Gemini; scores only come from it.
const evaluation = (overrides = {}) => ({
  transcript: 'Sentence number 1.',
  metrics: { overall: 88.5, accuracy: 90, fluency: 85, completeness: 100 },
  wordFeedback: [
    { word: 'Sentence', accuracy: 92, errorType: 'none' },
    { word: 'number', accuracy: 40, errorType: 'mispronunciation' },
  ],
  evaluatorVersion: 'fake:v1',
  ...overrides,
});
const gradedRequests = [];
let gradeWith = () => evaluation();
const fakeGrader = {
  name: 'fake',
  configured: true,
  async evaluate(request) {
    gradedRequests.push(request);
    return gradeWith(request);
  },
};
const noGrader = { name: 'none', configured: false };
const runWorker = (overrides = {}) =>
  runPronunciationWorkerOnce({ pool, storage, grader: fakeGrader, batchSize: 20, leaseSeconds: 60, ...overrides });
const submit = async () =>
  (await call('post', '/attempts', attemptBody(fixture.main.tasks[0].id, await readyMedia())).expect(202)).body.data;
const attemptRow = async (id) =>
  (
    await db.query(
      `SELECT a.status, a.retry_count AS "retryCount", a.error_code AS "errorCode", a.metrics,
        a.next_attempt_at > clock_timestamp() AS delayed, a.media_id AS "mediaId",
        m.status AS "mediaStatus", m.storage_key AS "storageKey"
      FROM learning.learning_pronunciation_attempts a JOIN learning.learning_media_objects m ON m.id = a.media_id
      WHERE a.id = $1`,
      [id],
    )
  ).rows[0];
const makeDue = (id) =>
  db.query(
    `UPDATE learning.learning_pronunciation_attempts SET next_attempt_at = clock_timestamp() - interval '1 second'
    WHERE id = $1`,
    [id],
  );

test('worker without a grader only cleans up: attempts stay pending without a score', async () => {
  const attempt = await submit();
  const stats = await runWorker({ grader: noGrader });
  assert.equal(stats.claimed, 0);
  const row = await attemptRow(attempt.id);
  assert.equal(row.status, 'pending');
  assert.equal(row.metrics, null);
  assert.equal(row.mediaStatus, 'ready');
  assert.equal((await call('get', `/attempts/${attempt.id}`).expect(200)).body.data.score, null);
});

test('worker grades pending attempts, stores the real score and deletes the recording', async () => {
  gradeWith = () => evaluation();
  const attempt = await submit();
  const { storageKey } = await attemptRow(attempt.id);
  const stats = await runWorker();
  assert.ok(stats.completed >= 1);

  const graded = (await call('get', `/attempts/${attempt.id}`).expect(200)).body.data;
  schema(graded, 'PronunciationAttempt');
  assert.equal(graded.status, 'completed');
  assert.equal(graded.score, 88.5);
  assert.deepEqual(graded.metrics, evaluation().metrics);
  assert.deepEqual(graded.wordFeedback, evaluation().wordFeedback);
  assert.equal(graded.transcript, 'Sentence number 1.');
  assert.equal(graded.errorCode, null);
  assert.ok(graded.completedAt);

  const request = gradedRequests.find(({ audio }) => audio.toString() === `audio:${storageKey}`);
  assert.deepEqual(
    { referenceText: request.referenceText, languageCode: request.languageCode, rubricVersion: request.rubricVersion },
    { referenceText: 'Sentence number 1.', languageCode: 'en', rubricVersion: 'v1' },
  );
  assert.equal((await attemptRow(attempt.id)).mediaStatus, 'deleted');
  assert.ok(removed.includes(storageKey));
  assert.equal(objects.has(storageKey), false);
});

test('worker retries temporary grader failures three times, then fails the attempt', async () => {
  gradeWith = () => {
    throw new GraderError('GRADER_UNAVAILABLE', { retryable: true });
  };
  const attempt = await submit();
  for (let retry = 1; retry <= 3; retry += 1) {
    await runWorker();
    const row = await attemptRow(attempt.id);
    assert.deepEqual(
      { status: row.status, retryCount: row.retryCount, errorCode: row.errorCode, delayed: row.delayed },
      { status: 'pending', retryCount: retry, errorCode: null, delayed: true },
    );
    // While retrying, clients only see "pending".
    assert.equal((await call('get', `/attempts/${attempt.id}`).expect(200)).body.data.errorCode, null);
    await makeDue(attempt.id);
  }
  await runWorker();
  const row = await attemptRow(attempt.id);
  assert.equal(row.status, 'failed');
  assert.equal(row.errorCode, 'GRADER_UNAVAILABLE');
  assert.equal(row.mediaStatus, 'deleted');
});

test('worker fails attempts at once for unusable audio, missing files and invalid grader output', async () => {
  gradeWith = () => {
    throw new GraderError('NO_SPEECH');
  };
  const silent = await submit();
  await runWorker();
  const silentRow = await attemptRow(silent.id);
  assert.deepEqual(
    [silentRow.status, silentRow.errorCode, silentRow.retryCount, silentRow.mediaStatus],
    ['failed', 'NO_SPEECH', 0, 'deleted'],
  );

  gradeWith = () => evaluation();
  const missing = await submit();
  objects.delete((await attemptRow(missing.id)).storageKey);
  await runWorker();
  assert.equal((await attemptRow(missing.id)).errorCode, 'MEDIA_MISSING');

  for (const invalid of [
    evaluation({ metrics: { overall: 150, accuracy: 90, fluency: 85, completeness: 100 } }),
    evaluation({ wordFeedback: [{ word: 'number', accuracy: 40, errorType: 'Monotone' }] }),
  ]) {
    gradeWith = () => invalid;
    const attempt = await submit();
    await runWorker();
    const row = await attemptRow(attempt.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.errorCode, 'INVALID_EVALUATION');
    assert.equal(row.metrics, null);
  }
});

test('worker fails attempts whose audio expired and recovers attempts left by a crashed worker', async () => {
  const expiring = await submit();
  await db.query(
    `UPDATE learning.learning_media_objects
    SET created_at = now() - interval '2 days', expires_at = now() - interval '1 day' WHERE id = $1`,
    [expiring.mediaId],
  );
  const stale = await submit();
  const exhausted = await submit();
  await db.query(
    `UPDATE learning.learning_pronunciation_attempts
    SET status = 'processing', claim_until = clock_timestamp() - interval '1 minute',
      retry_count = CASE WHEN id = $2 THEN 3 ELSE 0 END
    WHERE id IN ($1, $2)`,
    [stale.id, exhausted.id],
  );
  await runWorker({ grader: noGrader });

  const expired = await attemptRow(expiring.id);
  assert.deepEqual([expired.status, expired.errorCode, expired.mediaStatus], ['failed', 'MEDIA_EXPIRED', 'deleted']);
  const recovered = await attemptRow(stale.id);
  assert.deepEqual([recovered.status, recovered.retryCount, recovered.errorCode], ['pending', 1, null]);
  const timedOut = await attemptRow(exhausted.id);
  assert.deepEqual(
    [timedOut.status, timedOut.errorCode, timedOut.mediaStatus],
    ['failed', 'EVALUATION_TIMEOUT', 'deleted'],
  );
});

test('saveEvaluation only writes while the worker still holds the lease', async () => {
  const attempt = await submit();
  const { claimed } = await pronunciation.claimEvaluations({ limit: 20, leaseSeconds: 60, pool });
  const job = claimed.find(({ id }) => id === attempt.id);
  assert.match(job.lease, /\d{4}-\d{2}-\d{2}/);

  const stolen = { attemptId: job.id, lease: '2000-01-01 00:00:00+00', evaluation: evaluation() };
  assert.equal(await pronunciation.saveEvaluation({ input: stolen, pool }), null);
  assert.equal((await attemptRow(attempt.id)).status, 'processing');

  for (const { id, lease } of claimed) {
    const saved = await pronunciation.saveEvaluation({
      input: { attemptId: id, lease, evaluation: evaluation() },
      pool,
    });
    assert.equal(saved.status, 'completed');
  }
  // The lease ended with the first write.
  const again = { attemptId: job.id, lease: job.lease, evaluation: evaluation() };
  assert.equal(await pronunciation.saveEvaluation({ input: again, pool }), null);
});

// --- Gemini pronunciation adapter (fake fetch; no network).
function wav({ sampleRate = 16000, channels = 1, bits = 16, seconds = 1, codec = 1 } = {}) {
  const dataBytes = Math.round((seconds * sampleRate * channels * bits) / 8);
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(codec, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE((sampleRate * channels * bits) / 8, 28);
  buffer.writeUInt16LE((channels * bits) / 8, 32);
  buffer.writeUInt16LE(bits, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

test('Gemini grader sends the WAV and reference text, then maps word feedback to the contract scores', async () => {
  const calls = [];
  let reply;
  const fetch = async (url, options) => {
    calls.push({ url: String(url), ...options, body: JSON.parse(options.body) });
    return reply();
  };
  const json = (status, body) => () => new Response(JSON.stringify(body), { status });
  const gemini = (result) =>
    json(200, {
      candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] }, finishReason: 'STOP' }],
      modelVersion: 'gemini-3.1-flash-lite',
    });
  const geminiConfig = { PRONUNCIATION_GRADER: 'gemini', AI_PROVIDER: 'gemini', AI_API_KEY: 'ai-key' };
  const grader = createPronunciationGrader(parseEnv(geminiConfig), { fetch });
  assert.equal(grader.name, 'gemini');
  assert.equal(grader.configured, true);
  const audio = wav();
  const request = { audio, referenceText: 'Good morning everyone.', languageCode: 'en', rubricVersion: 'v1' };
  const graded = {
    speechDetected: true,
    transcript: 'Good morning.',
    fluency: 90,
    words: [
      { word: 'Good', accuracy: 98, errorType: 'none' },
      { word: 'morning', accuracy: 61, errorType: 'mispronunciation' },
      { word: 'everyone', accuracy: 35, errorType: 'omission' },
    ],
  };

  reply = gemini(graded);
  // accuracy = mean of the said words (98, 61), completeness = 2 of 3 reference words said;
  // overall = 60% accuracy + 20% fluency + 20% completeness.
  assert.deepEqual(await grader.evaluate(request), {
    transcript: 'Good morning.',
    metrics: { overall: 79, accuracy: 79.5, fluency: 90, completeness: 66.7 },
    wordFeedback: [
      { word: 'Good', accuracy: 98, errorType: 'none' },
      { word: 'morning', accuracy: 61, errorType: 'mispronunciation' },
      { word: 'everyone', accuracy: 0, errorType: 'omission' },
    ],
    evaluatorVersion: 'gemini:gemini-3.1-flash-lite:v1',
  });
  const [first] = calls;
  assert.match(first.url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.1-flash-lite:generateContent$/);
  assert.equal(first.method, 'POST');
  assert.equal(first.headers['x-goog-api-key'], 'ai-key');
  const [content] = first.body.contents;
  assert.deepEqual(content.parts, [
    { inlineData: { mimeType: 'audio/wav', data: audio.toString('base64') } },
    { text: 'Reference text:\nGood morning everyone.' },
  ]);
  assert.equal(first.body.generationConfig.temperature, 0);
  assert.equal(first.body.generationConfig.responseMimeType, 'application/json');
  assert.ok(first.body.generationConfig.responseSchema.properties.words);
  assert.match(first.body.systemInstruction.parts[0].text, /learners of English/);
  await grader.evaluate({ ...request, languageCode: 'zh' });
  assert.match(calls.at(-1).body.systemInstruction.parts[0].text, /learners of Mandarin Chinese[\s\S]*its tone/);

  // Insertions are listed but do not count as reference words for completeness.
  reply = gemini({ ...graded, words: [...graded.words.slice(0, 2), { word: 'um', accuracy: 50, errorType: 'insertion' }] });
  assert.equal((await grader.evaluate(request)).metrics.completeness, 100);

  const networkDown = () => {
    throw new TypeError('fetch failed');
  };
  for (const [response, code, retryable] of [
    [json(429, {}), 'GRADER_UNAVAILABLE', true],
    [json(503, {}), 'GRADER_UNAVAILABLE', true],
    [networkDown, 'GRADER_UNAVAILABLE', true],
    [json(200, { promptFeedback: { blockReason: 'SAFETY' } }), 'AUDIO_REJECTED', false],
    [gemini({ ...graded, speechDetected: false, words: [] }), 'NO_SPEECH', false],
    [json(200, { candidates: [{ content: { parts: [{ text: 'not json' }] } }] }), 'INVALID_EVALUATION', true],
    [gemini({ ...graded, words: [] }), 'INVALID_EVALUATION', true],
    [gemini({ ...graded, fluency: 'high' }), 'INVALID_EVALUATION', true],
    [gemini({ ...graded, words: [{ word: 'Good', accuracy: 90, errorType: 'tone' }] }), 'INVALID_EVALUATION', true],
    [gemini({ ...graded, words: [{ word: 'um', accuracy: 50, errorType: 'insertion' }] }), 'INVALID_EVALUATION', true],
  ]) {
    reply = response;
    await assert.rejects(grader.evaluate(request), { name: 'GraderError', code, retryable });
  }

  // Unsupported audio or language is rejected before any request.
  const before = calls.length;
  for (const [bad, code] of [
    [wav({ sampleRate: 44100 }), 'AUDIO_FORMAT_UNSUPPORTED'],
    [wav({ channels: 2 }), 'AUDIO_FORMAT_UNSUPPORTED'],
    [wav({ bits: 8 }), 'AUDIO_FORMAT_UNSUPPORTED'],
    [wav({ codec: 3, bits: 32 }), 'AUDIO_FORMAT_UNSUPPORTED'],
    [Buffer.from('not a wav file'), 'AUDIO_FORMAT_UNSUPPORTED'],
    [wav({ seconds: 31 }), 'AUDIO_TOO_LONG'],
  ]) {
    await assert.rejects(grader.evaluate({ ...request, audio: bad }), { code, retryable: false });
  }
  await assert.rejects(grader.evaluate({ ...request, languageCode: 'fr' }), { code: 'LANGUAGE_UNSUPPORTED' });
  assert.equal(calls.length, before);

  assert.equal(createPronunciationGrader(parseEnv({})).configured, false);
  assert.throws(() => parseEnv({ PRONUNCIATION_GRADER: 'gemini' }), /PRONUNCIATION_GRADER=gemini needs PRONUNCIATION_AI_API_KEY/);
  assert.throws(() => parseEnv({ PRONUNCIATION_GRADER: 'azure' }), /PRONUNCIATION_GRADER/);

  // An own pronunciation key/model works without the shared AI settings and wins over them.
  const ownKey = createPronunciationGrader(
    parseEnv({
      PRONUNCIATION_GRADER: 'gemini',
      PRONUNCIATION_AI_API_KEY: 'speech-key',
      PRONUNCIATION_AI_MODEL: 'gemini-speech-test',
    }),
    { fetch },
  );
  assert.equal(ownKey.configured, true);
  reply = gemini(graded);
  await ownKey.evaluate(request);
  assert.equal(calls.at(-1).headers['x-goog-api-key'], 'speech-key');
  assert.match(calls.at(-1).url, /models\/gemini-speech-test:generateContent$/);
  const both = createPronunciationGrader(
    parseEnv({ ...geminiConfig, PRONUNCIATION_AI_API_KEY: 'speech-key', AI_BASE_URL: 'https://aiplatform.googleapis.com' }),
    { fetch },
  );
  await both.evaluate(request);
  assert.equal(calls.at(-1).headers['x-goog-api-key'], 'speech-key');
  assert.match(calls.at(-1).url, /^https:\/\/generativelanguage\.googleapis\.com\//);
});

test('Supabase Storage adapter downloads recordings for the worker', async () => {
  const calls = [];
  let reply;
  const adapter = createStorage(
    {
      SUPABASE_URL: 'https://demo.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service-key',
      PRONUNCIATION_BUCKET: 'pronunciation-audio',
    },
    {
      fetch: async (url, options) => {
        calls.push({ url, ...options });
        return reply();
      },
    },
  );
  reply = () => new Response(Buffer.from('RIFFdata'), { status: 200 });
  assert.equal((await adapter.download('u1/m1.wav')).toString(), 'RIFFdata');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].url, 'https://demo.supabase.co/storage/v1/object/pronunciation-audio/u1/m1.wav');
  reply = () => new Response('{}', { status: 400 });
  assert.equal(await adapter.download('u1/missing.wav'), null);
  reply = () => new Response('{}', { status: 500 });
  await assert.rejects(adapter.download('u1/m1.wav'), { status: 503 });
});

test('assessment recordings use the same upload flow, may last longer and never feed pronunciation attempts', async () => {
  const body = upload({ purpose: 'assessment', durationMs: 120000, clientRequestId: 'assessment-upload' });
  const media = (await call('post', '/media', body, 'other').expect(201)).body.data;
  schema(media);
  assert.equal(media.purpose, 'assessment');
  // A retry matches; the same request ID for a pronunciation upload is a different payload.
  assert.equal((await call('post', '/media', body, 'other').expect(201)).body.data.id, media.id);
  await call('post', '/media', { ...body, purpose: undefined, durationMs: 3200 }, 'other').expect(409);
  assert.equal((await call('post', '/media', upload()).expect(201)).body.data.purpose, 'pronunciation');
  await call('post', '/media', upload({ durationMs: 30001 })).expect(422);

  objects.set((await storedRow(media.id)).storageKey, { sizeBytes: 4096, contentType: 'audio/wav' });
  assert.equal(
    (await call('post', `/media/${media.id}/complete`, undefined, 'other').expect(200)).body.data.status,
    'ready',
  );
  const misuse = await call('post', '/attempts', attemptBody(fixture.main.tasks[0].id, media.id), 'other').expect(404);
  assert.match(misuse.body.error.message, /Audio upload was not found/);
});

test('media cleanup deletes expired unused files and every file of deleted accounts, keeping files still needed', async () => {
  const gone = (await db.query("INSERT INTO learning.learning_users (display_name) VALUES ('gone') RETURNING id"))
    .rows[0].id;
  const row = async (owner, { expired = true, purpose = 'pronunciation', status = 'ready' } = {}) =>
    add('learning_media_objects', {
      owner_id: owner,
      purpose,
      storage_key: `${owner}/${randomUUID()}.wav`,
      content_type: 'audio/wav',
      size_bytes: 4096,
      duration_ms: 3000,
      status,
      // Pronunciation uploads must expire within 24 hours of creation.
      consented_at: new Date(Date.now() - (expired ? 2 * 86400000 : 0)),
      created_at: new Date(Date.now() - (expired ? 2 * 86400000 : 0)),
      expires_at: new Date(Date.now() + (expired ? -86400000 : 3600000)),
    });
  const expiredUnused = await row(users.learner, { status: 'pending' });
  const live = await row(users.learner, { expired: false });
  const ofDeletedAccount = await row(gone, { expired: false, purpose: 'assessment' });
  const failing = await row(users.learner);
  // A pronunciation attempt still waiting for the grader keeps its recording, even past the upload window.
  const queuedId = await readyMedia();
  await call('post', '/attempts', attemptBody(fixture.main.tasks[0].id, queuedId)).expect(202);
  await db.query(
    `UPDATE learning.learning_media_objects SET created_at = now() - interval '2 days',
    expires_at = now() - interval '1 day' WHERE id = $1`,
    [queuedId],
  );
  await db.query("UPDATE learning.learning_users SET status = 'deleted', email = NULL WHERE id = $1", [gone]);

  const deletedKeys = [];
  const fake = {
    requireConfigured() {},
    async remove(key) {
      if (key === failing.storage_key) throw new Error('storage down');
      deletedKeys.push(key);
    },
  };
  const result = await runMediaCleanupOnce({ storage: fake, pool });
  assert.ok(result.deleted >= 2);
  assert.ok(result.failed >= 1);
  const status = async (id) =>
    (
      await db.query(
        'SELECT status, deleted_at IS NOT NULL AS "hasDeletedAt" FROM learning.learning_media_objects WHERE id = $1',
        [id],
      )
    ).rows[0];
  assert.deepEqual(await status(expiredUnused.id), { status: 'deleted', hasDeletedAt: true });
  assert.deepEqual(await status(ofDeletedAccount.id), { status: 'deleted', hasDeletedAt: true });
  assert.ok(deletedKeys.includes(expiredUnused.storage_key));
  assert.ok(deletedKeys.includes(ofDeletedAccount.storage_key));
  assert.equal((await status(live.id)).status, 'ready');
  assert.equal((await status(queuedId)).status, 'ready');
  // A failed Storage delete keeps the row so the next run retries it.
  assert.equal((await status(failing.id)).status, 'ready');

  // Unconfigured Storage fails before touching any row.
  await assert.rejects(
    runMediaCleanupOnce({
      storage: {
        requireConfigured() {
          throw new Error('not configured');
        },
      },
      pool,
    }),
    /not configured/,
  );
});
