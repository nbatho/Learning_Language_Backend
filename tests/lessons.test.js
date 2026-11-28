import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { dataSchemas } from '../src/routes/contracts.js';
import { runWithPool } from '../src/database/pool.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import * as service from '../src/modules/lessons/lessons.service.js';
import * as repository from '../src/modules/lessons/lessons.repository.js';

const config = parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 5000 });
const base = '/api/v2/lessons';
let db, pool, app, approvedImport, draftImport, en, zh;
const users = {}, curricula = {};
let position = 0;
const get = (path, token = 'learner') => request(app).get(`${base}${path}`).set('Authorization', `Bearer ${token}`);
const publish = (lesson, expectedVersion = lesson.revision, token = 'admin', target = app) => request(target)
  .post(`${base}/${lesson.id}/publish`).set('Authorization', `Bearer ${token}`).send({ expectedVersion });

async function add(table, values) {
  const columns = Object.keys(values);
  return (await db.query(`INSERT INTO learning.${table} (${columns.join(',')})
    VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, Object.values(values))).rows[0];
}

async function course(language = 'en', status = 'published') {
  const row = await add('learning_courses', { curriculum_id: curricula[language], language_code: language,
    slug: randomUUID(), title: 'Lessons test', status });
  row.unit = await add('learning_units', { course_id: row.id, title: 'Unit 1', position: 1 });
  return row;
}

async function lesson(owner = en, overrides = {}, { status = 'published', exercises = true, key = true, skill = 'reading', stimulusId = null } = {}) {
  const row = await add('learning_lessons', { course_id: owner.id, unit_id: owner.unit.id, language_code: owner.language_code,
    stable_key: randomUUID(), revision: 1, title: 'Lesson', skill, position: ++position, estimated_minutes: 5,
    import_id: approvedImport, content: { stimuli: [] }, ...overrides });
  if (exercises) {
    const exercise = await add('learning_exercises', { lesson_id: row.id, course_id: row.course_id,
      language_code: row.language_code, stimulus_id: stimulusId, type: 'multiple_choice', skill,
      difficulty: 'basic', prompt: 'Choose', options: [{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }],
      estimated_minutes: 1, position: 1 });
    if (key) await add('learning_exercise_keys', { exercise_id: exercise.id, grading: { answer: 'a' }, explanation: 'private key' });
  }
  if (status !== 'draft') {
    await db.query("UPDATE learning.learning_lessons SET status='published', published_at=now() WHERE id=$1", [row.id]);
    if (status === 'archived') await db.query("UPDATE learning.learning_lessons SET status='archived' WHERE id=$1", [row.id]);
  }
  return row;
}

async function complete(row, userId = users.learner) {
  const exercise = (await db.query('SELECT id FROM learning.learning_exercises WHERE lesson_id=$1', [row.id])).rows[0];
  await add('learning_attempts', { user_id: userId, course_id: row.course_id, lesson_id: row.id,
    content_version: row.revision, client_request_id: randomUUID(), payload_hash: 'd'.repeat(64),
    answers: [{ exerciseId: exercise.id, value: 'a' }], result: { score: 100 }, total_items: 1, correct_items: 1 });
}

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
  for (const name of ['learner', 'other', 'outsider', 'admin']) {
    users[name] = (await add('learning_users', { display_name: name })).id;
  }
  approvedImport = (await add('learning_content_imports', { manifest_key: 'lessons-approved', manifest_hash: 'a'.repeat(64),
    authored_by: users.admin, reviewed_by: users.other, reviewed_at: new Date(), status: 'approved', source_references: [] })).id;
  draftImport = (await add('learning_content_imports', { manifest_key: 'lessons-draft', manifest_hash: 'b'.repeat(64),
    authored_by: users.admin, source_references: [] })).id;
  for (const language of ['en', 'zh', 'fr']) {
    await add('learning_languages', { code: language, name: language,
      capabilities: { features: { reading: true, listening: true, writing: false } } });
    curricula[language] = (await add('learning_curriculum_versions', { language_code: language, framework_code: 'supplementary',
      edition: 'test', source_url: 'https://example.invalid/lessons', retrieved_on: '2026-10-12', source_hash: 'c'.repeat(64) })).id;
  }
  en = await course();
  zh = await course('zh');
  for (const owner of [en, zh]) {
    for (const name of ['learner', 'other']) await add('learning_enrollments', { user_id: users[name], course_id: owner.id });
  }
  app = createApp({ config, pool, verifyAccessToken: async (token) => users[token]
    ? { id: users[token], roles: [token === 'admin' ? 'content_admin' : 'learner'] } : null });
});

after(async () => { await db?.close(); });

test('lessons expose five service operations; progress data comes from the progress service', () => {
  const names = ['listLessons', 'getLesson', 'getLessonProgress', 'checkLessonAccess', 'publishLesson'].sort();
  assert.deepEqual(Object.keys(service).sort(), names);
  assert.deepEqual(Object.keys(repository).sort(), names.filter((name) => name !== 'getLessonProgress'));
});

test('listing follows unit and lesson positions, paginates without gaps and only returns public metadata', async () => {
  const owner = await course();
  const unit2 = await add('learning_units', { course_id: owner.id, title: 'Unit 2', position: 2 });
  const last = await lesson(owner, { unit_id: unit2.id, position: 1, id: '00000000-0000-4000-8000-000000000001' });
  const second = await lesson(owner, { position: 2 });
  const first = await lesson(owner, { position: 1 });
  await lesson(owner, {}, { status: 'draft' });
  await lesson(owner, {}, { status: 'archived' });
  await lesson(owner, { purpose: 'assessment_bank' });
  const page1 = (await get(`?courseId=${owner.id}&limit=2`).expect(200)).body.data;
  assert.deepEqual(page1.items.map((item) => item.id), [first.id, second.id]);
  assert.equal(page1.nextCursor, second.id);
  const page2 = (await get(`?courseId=${owner.id}&limit=2&cursor=${page1.nextCursor}`).expect(200)).body.data;
  assert.deepEqual(page2.items.map((item) => item.id), [last.id]);
  assert.equal(page2.nextCursor, null);
  for (const item of [...page1.items, ...page2.items]) {
    assert.ok(z.fromJSONSchema(dataSchemas.Lesson).safeParse(item).success);
    assert.equal(item.content, undefined);
  }
  assert.deepEqual((await get(`?courseId=${owner.id}&unitId=${unit2.id}`).expect(200)).body.data.items.map((item) => item.id), [last.id]);
  assert.deepEqual((await get(`?courseId=${owner.id}&unitId=${zh.unit.id}`).expect(200)).body.data, { items: [], nextCursor: null });
  assert.deepEqual((await get(`?courseId=${owner.id}&cursor=${randomUUID()}`).expect(200)).body.data, { items: [], nextCursor: null });
  const empty = await course();
  assert.deepEqual((await get(`?courseId=${empty.id}`).expect(200)).body.data, { items: [], nextCursor: null });
});

test('lesson content whitelists public blocks and stimuli and hides keys, metadata and audio text/transcripts', async () => {
  for (const owner of [en, zh]) {
    const row = await lesson(owner, { content: { answer: 'private', grading: { answer: 'private' },
      objective: 'Public objective', blocks: [
        { type: 'text', text: 'Public block', solution: 'private' },
        { type: 'answer', text: 'private' },
      ], stimuli: [
      { id: randomUUID(), type: 'text', text: 'Public reading', transcript: 'private', metadata: { answer: 'private' } },
      { type: 'audio', mediaPath: '/audio/lesson.mp3', text: 'private', transcript: 'private', metadata: { answer: 'private' } },
      { type: 'image', mediaUrl: 'https://example.invalid/lesson.png', transcript: 'private' },
    ] } });
    const data = (await get(`/${row.id}`).expect(200)).body.data;
    assert.ok(z.fromJSONSchema(dataSchemas.Lesson).safeParse(data).success);
    assert.deepEqual(data.content, { objective: 'Public objective', blocks: [{ type: 'text', text: 'Public block' }], stimuli: [
      { type: 'text', text: 'Public reading' }, { type: 'audio', mediaUrl: '/audio/lesson.mp3' },
      { type: 'image', mediaUrl: 'https://example.invalid/lesson.png' },
    ] });
    assert.ok(!JSON.stringify(data).includes('private'));
    assert.deepEqual(Object.keys(data).sort(), ['id', 'courseId', 'unitId', 'title', 'contentVersion', 'status', 'content'].sort());
  }
});

test('access requires enrollment, an active learner and completed prerequisites belonging to the caller', async () => {
  const prerequisite = await lesson();
  const row = await lesson(en, {}, { status: 'draft' });
  await add('learning_lesson_prerequisites', { lesson_id: row.id, prerequisite_id: prerequisite.id, course_id: en.id });
  await publish(row).expect(200);
  assert.equal((await get(`/${row.id}`, 'outsider').expect(403)).body.error.code, 'FORBIDDEN');
  await complete(prerequisite, users.other);
  assert.equal((await get(`/${row.id}`).expect(403)).body.error.code, 'FORBIDDEN');
  await get(`/${row.id}`, 'other').expect(200);
  await complete(prerequisite);
  await get(`/${row.id}`).expect(200);
  const access = await runWithPool(pool, () => service.checkLessonAccess({ user: { id: users.learner }, input: { params: { lessonId: row.id } } }));
  assert.deepEqual(access, { lessonId: row.id, contentVersion: 1 });
  await db.query("UPDATE learning.learning_users SET status='suspended' WHERE id=$1", [users.learner]);
  try { await get(`/${row.id}`).expect(403); }
  finally { await db.query("UPDATE learning.learning_users SET status='active' WHERE id=$1", [users.learner]); }
});

test('hidden lessons, courses and languages do not expose content', async () => {
  const hidden = [await lesson(en, {}, { status: 'draft' }), await lesson(en, {}, { status: 'archived' }),
    await lesson(en, { purpose: 'assessment_bank' })];
  for (const status of ['draft', 'archived']) {
    const owner = await course('en', status);
    hidden.push(await lesson(owner));
    await get(`?courseId=${owner.id}`).expect(404);
    await publish(await lesson(owner, {}, { status: 'draft' })).expect(404);
  }
  hidden.push(await lesson(await course('fr')));
  await publish(await lesson(await course('fr'), {}, { status: 'draft' })).expect(404);
  for (const row of hidden) assert.equal((await get(`/${row.id}`).expect(404)).body.error.code, 'NOT_FOUND');
  await get(`/${randomUUID()}`).expect(404);
  await publish({ id: randomUUID(), revision: 1 }).expect(404);
  await get(`?courseId=${randomUUID()}`).expect(404);
  const row = await lesson(zh);
  await db.query("UPDATE learning.learning_languages SET enabled=false WHERE code='zh'");
  try { await get(`/${row.id}`).expect(404); await get(`?courseId=${zh.id}`).expect(404); }
  finally { await db.query("UPDATE learning.learning_languages SET enabled=true WHERE code='zh'"); }
});

test('language and course flags apply to lesson and exercise skills, including mixed lessons', async () => {
  const row = await lesson(en, { skill: 'mixed' });
  await db.query('UPDATE learning.learning_courses SET feature_flags=$2 WHERE id=$1', [en.id, { reading: false }]);
  try { assert.equal((await get(`/${row.id}`).expect(403)).body.error.code, 'FORBIDDEN'); }
  finally { await db.query("UPDATE learning.learning_courses SET feature_flags='{}' WHERE id=$1", [en.id]); }
  const disabled = await lesson(en, {}, { skill: 'writing' });
  await db.query('UPDATE learning.learning_courses SET feature_flags=$2 WHERE id=$1', [en.id, { writing: true }]);
  try { assert.equal((await get(`/${disabled.id}`).expect(403)).body.error.code, 'FORBIDDEN'); }
  finally { await db.query("UPDATE learning.learning_courses SET feature_flags='{}' WHERE id=$1", [en.id]); }
});

test('lesson progress is served only by the lessons route with the personal history', async () => {
  const row = await lesson();
  await complete(row);
  const data = (await get(`/${row.id}/progress`).expect(200)).body.data;
  // The duplicate progress route was removed; only /lessons/:lessonId/progress serves this data.
  await request(app).get(`/api/v2/progress/lessons/${row.id}`).set('Authorization', 'Bearer learner').expect(404);
  assert.deepEqual(Object.keys(data).sort(), ['attemptCount', 'bestScore', 'completedAt', 'lessonId', 'status']);
  assert.equal(data.lessonId, row.id);
  assert.equal(data.status, 'completed');
  assert.equal(data.bestScore, 100);
  assert.equal(data.attemptCount, 1);
  assert.equal((await get(`/${row.id}/progress`, 'other').expect(200)).body.data.status, 'not_started');
  await get(`/${row.id}/progress`, 'outsider').expect(403);
});

test('authentication, publication permission and validation reject invalid requests', async () => {
  const row = await lesson(en, {}, { status: 'draft' });
  for (const path of [`?courseId=${en.id}`, `/${row.id}`, `/${row.id}/progress`]) await request(app).get(`${base}${path}`).expect(401);
  await request(app).post(`${base}/${row.id}/publish`).send({ expectedVersion: 1 }).expect(401);
  await get(`?courseId=${en.id}`, 'invalid').expect(401);
  await publish(row, 1, 'learner').expect(403);
  for (const query of ['', '?courseId=invalid', `?courseId=${en.id}&limit=0`, `?courseId=${en.id}&limit=101`,
    `?courseId=${en.id}&cursor=invalid`, `?courseId=${en.id}&unitId=invalid`, `?courseId=${en.id}&userId=${users.other}`]) {
    await get(query).expect(422);
  }
  await get('/invalid').expect(422);
  await publish(row, 0).expect(422);
  await publish(row, '1').expect(422);
  await assert.rejects(service.publishLesson({ user: { id: users.learner, roles: ['learner'] } }), { status: 403 });
});

test('publication checks expected revision and is idempotent without changing published_at', async () => {
  const row = await lesson(en, {}, { status: 'draft' });
  assert.equal((await publish(row, 2).expect(409)).body.error.code, 'CONFLICT');
  const data = (await publish(row).expect(200)).body.data;
  assert.ok(z.fromJSONSchema(dataSchemas.Lesson).safeParse(data).success);
  assert.equal(data.status, 'published');
  assert.equal(data.contentVersion, 1);
  const timestamp = (await db.query('SELECT published_at FROM learning.learning_lessons WHERE id=$1', [row.id])).rows[0].published_at;
  assert.deepEqual((await publish(row).expect(200)).body.data, data);
  assert.deepEqual((await db.query('SELECT published_at FROM learning.learning_lessons WHERE id=$1', [row.id])).rows[0].published_at, timestamp);
  await publish(row, 2).expect(409);
  await db.query("UPDATE learning.learning_lessons SET status='archived' WHERE id=$1", [row.id]);
  assert.equal((await publish(row).expect(409)).body.error.code, 'CONFLICT');
});

test('publication rejects unapproved imports, missing exercises/keys, invalid media and stale stimulus references', async () => {
  const invalid = [
    await lesson(en, { import_id: draftImport }, { status: 'draft' }),
    await lesson(en, {}, { status: 'draft', exercises: false }),
    await lesson(en, {}, { status: 'draft', key: false }),
    await lesson(en, { content: { stimuli: {} } }, { status: 'draft' }),
    await lesson(en, { content: { stimuli: [{ type: 'audio' }] } }, { status: 'draft' }),
    await lesson(en, { content: { stimuli: [{ type: 'text', text: '   ' }] } }, { status: 'draft' }),
  ];
  const stimulusId = randomUUID();
  const stale = await lesson(en, { content: { stimuli: [{ id: stimulusId, type: 'text', text: 'Read' }] } },
    { status: 'draft', stimulusId });
  await db.query("UPDATE learning.learning_lessons SET content='{}' WHERE id=$1", [stale.id]);
  invalid.push(stale);
  for (const row of invalid) {
    await publish(row).expect(422);
    assert.deepEqual((await db.query('SELECT status,published_at FROM learning.learning_lessons WHERE id=$1', [row.id])).rows[0],
      { status: 'draft', published_at: null });
  }
  const disabled = await lesson(en, {}, { status: 'draft', skill: 'writing' });
  assert.equal((await publish(disabled).expect(403)).body.error.code, 'FORBIDDEN');
});

test('publication replaces only the explicitly superseded revision and keeps its content and history', async () => {
  const old = await lesson();
  await complete(old);
  const row = await lesson(en, { stable_key: old.stable_key, revision: 2, supersedes_id: old.id, position: old.position }, { status: 'draft' });
  const original = (await db.query('SELECT content,published_at FROM learning.learning_lessons WHERE id=$1', [old.id])).rows[0];
  assert.equal((await publish(row).expect(200)).body.data.contentVersion, 2);
  const archived = (await db.query('SELECT status,content,published_at FROM learning.learning_lessons WHERE id=$1', [old.id])).rows[0];
  assert.deepEqual(archived, { status: 'archived', ...original });
  await get(`/${old.id}`).expect(404);
  assert.equal((await get(`/${old.id}/progress`).expect(200)).body.data.status, 'completed');
  const wrong = await lesson(en, { supersedes_id: old.id }, { status: 'draft' });
  assert.equal((await publish(wrong).expect(422)).body.error.code, 'VALIDATION_ERROR');
});

test('slot conflicts and database failures roll back both publication and archiving', async () => {
  const old = await lesson();
  const occupied = await lesson();
  const row = await lesson(en, { stable_key: old.stable_key, revision: 2, supersedes_id: old.id, position: occupied.position }, { status: 'draft' });
  assert.equal((await publish(row).expect(409)).body.error.code, 'CONFLICT');
  assert.equal((await db.query('SELECT status FROM learning.learning_lessons WHERE id=$1', [old.id])).rows[0].status, 'published');
  assert.equal((await db.query('SELECT status FROM learning.learning_lessons WHERE id=$1', [row.id])).rows[0].status, 'draft');
  await db.query('UPDATE learning.learning_lessons SET position=$2 WHERE id=$1', [row.id, old.position]);
  let released = false;
  const failingPool = { query: (...args) => pool.query(...args), async connect() {
    const client = await pool.connect();
    return { async query(sql, params) {
      const result = await client.query(sql, params);
      if (sql.includes("SET status = 'published', published_at")) throw new Error('Simulated publication failure');
      return result;
    }, release(broken) { released = true; client.release(broken); } };
  } };
  const failingApp = createApp({ config, pool: failingPool,
    verifyAccessToken: async () => ({ id: users.admin, roles: ['content_admin'] }) });
  await publish(row, 2, 'admin', failingApp).expect(500);
  assert.ok(released);
  assert.equal((await db.query('SELECT status FROM learning.learning_lessons WHERE id=$1', [old.id])).rows[0].status, 'published');
  assert.deepEqual((await db.query('SELECT status,published_at FROM learning.learning_lessons WHERE id=$1', [row.id])).rows[0],
    { status: 'draft', published_at: null });
});

test('repeated simultaneous publication requests return the same published revision', async () => {
  const row = await lesson(en, {}, { status: 'draft' });
  const responses = await Promise.all(Array.from({ length: 3 }, () => publish(row).expect(200)));
  for (const response of responses) assert.deepEqual(response.body.data, responses[0].body.data);
});
