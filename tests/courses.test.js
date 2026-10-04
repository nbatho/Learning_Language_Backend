import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { dataSchemas } from '../src/routes/contracts.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

const config = parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 1000 });
const base = '/api/v2/courses';
const englishIds = Array.from({ length: 25 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
const chineseId = '00000000-0000-4000-8000-000000000026';
const hidden = { draft: randomUUID(), archived: randomUUID(), unsupported: randomUUID() };
let db, pool, app, learner, other;
const get = (path, token = 'learner') => request(app).get(`${base}${path}`).set('Authorization', `Bearer ${token}`);
const enroll = (courseId, token = 'learner') => request(app).post(`${base}/${courseId}/enrollments`)
  .set('Authorization', `Bearer ${token}`);

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  // PGlite has one connection; serialize transactions instead of allowing overlapping BEGINs.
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
  learner = (await db.query("INSERT INTO learning.learning_users (display_name) VALUES ('Learner') RETURNING id")).rows[0].id;
  other = (await db.query("INSERT INTO learning.learning_users (display_name) VALUES ('Other learner') RETURNING id")).rows[0].id;
  for (const language of ['en', 'zh', 'fr']) {
    await db.query(`INSERT INTO learning.learning_languages (code, name, capabilities) VALUES ($1, $2, $3)`,
      [language, language === 'en' ? 'Tiếng Anh' : language === 'zh' ? 'Tiếng Trung' : 'Other',
        { features: { writing: false, reading: true, community: true, unknown: true, games: 'yes' }, ocrScript: 'private metadata' }]);
    const curriculum = (await db.query(`INSERT INTO learning.learning_curriculum_versions
      (language_code, framework_code, edition, source_url, retrieved_on, source_hash)
      VALUES ($1, 'supplementary', 'test', 'https://example.invalid/courses-test', '2026-10-04', $2) RETURNING id`,
    [language, 'a'.repeat(64)])).rows[0].id;
    const ids = language === 'en' ? [...englishIds, hidden.draft, hidden.archived]
      : language === 'zh' ? [chineseId] : [hidden.unsupported];
    for (const id of ids) {
      const status = id === hidden.draft ? 'draft' : id === hidden.archived ? 'archived' : 'published';
      await db.query(`INSERT INTO learning.learning_courses
        (id, curriculum_id, language_code, slug, title, level_label, target_band, status, feature_flags)
        VALUES ($1::uuid, $2, $3, $1::uuid::text, $4, $5, $6, $7, $8)`,
      [id, curriculum, language, `Course ${id}`, id === chineseId ? ' HSK 1 ' : id === englishIds[2] ? '   ' : null,
        id === englishIds[0] ? 6.5 : null, status, { writing: true, reading: false, community: true, unknown: true, games: 'yes' }]);
    }
  }
  for (const [courseId, position] of [[englishIds[0], 2], [englishIds[0], 1], [hidden.draft, 1], [chineseId, 1]]) {
    await db.query('INSERT INTO learning.learning_units (course_id, title, position) VALUES ($1, $2, $3)',
      [courseId, `Unit ${position}`, position]);
  }
  app = createApp({ config, pool, verifyAccessToken: async (token) =>
    token === 'learner' ? { id: learner, roles: ['learner'] }
      : token === 'other' ? { id: other, roles: ['learner'] } : null });
});

after(async () => { await db?.close(); });

test('courses retain the original service and repository interfaces', async () => {
  const names = ['listLanguages', 'listCourses', 'getCourse', 'listUnits', 'enrollCourse', 'listEnrollments'].sort();
  const service = await import('../src/modules/courses/courses.service.js');
  const repository = await import('../src/modules/courses/courses.repository.js');
  assert.deepEqual(Object.keys(service).sort(), names);
  assert.deepEqual(Object.keys(repository), ['createRepository']);
  assert.deepEqual(Object.keys(repository.createRepository(pool)).sort(), names);
});

test('languages expose only supported boolean feature flags and enabled en/zh', async () => {
  const response = await get('/languages').expect(200);
  assert.deepEqual(response.body.data, [
    { code: 'en', name: 'Tiếng Anh', capabilities: { writing: false, reading: true } },
    { code: 'zh', name: 'Tiếng Trung', capabilities: { writing: false, reading: true } },
  ]);
  for (const language of response.body.data) assert.ok(z.fromJSONSchema(dataSchemas.Language).safeParse(language).success);
  await db.query("UPDATE learning.learning_languages SET enabled=false WHERE code='zh'");
  try {
    assert.deepEqual((await get('/languages').expect(200)).body.data.map((item) => item.code), ['en']);
    assert.equal((await get('?languageCode=zh').expect(200)).body.data.items.length, 0);
    for (const suffix of ['', '/units', '/enrollments']) {
      const response = suffix === '/enrollments' ? await enroll(chineseId).expect(404) : await get(`/${chineseId}${suffix}`).expect(404);
      assert.equal(response.body.error.code, 'COURSE_NOT_FOUND');
    }
  } finally {
    await db.query("UPDATE learning.learning_languages SET enabled=true WHERE code='zh'");
  }
});

test('published courses use default pagination, language filters and UUID cursors without duplicates', async () => {
  const first = (await get('').expect(200)).body.data;
  assert.deepEqual(first.items.map((item) => item.id), englishIds.slice(0, 20));
  assert.equal(first.nextCursor, englishIds[19]);
  const second = (await get(`?cursor=${first.nextCursor}`).expect(200)).body.data;
  assert.deepEqual(second.items.map((item) => item.id), [...englishIds.slice(20), chineseId]);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.items, ...second.items].map((item) => item.id)).size, 26);
  const filtered = (await get('?languageCode=en&limit=100').expect(200)).body.data;
  assert.deepEqual(filtered.items.map((item) => item.id), englishIds);
  assert.equal(filtered.nextCursor, null);
  const one = (await get('?limit=1&languageCode=zh').expect(200)).body.data;
  assert.equal(one.items[0].id, chineseId);
  assert.equal(one.nextCursor, null);
  assert.deepEqual((await get(`?languageCode=zh&cursor=${chineseId}`).expect(200)).body.data, { items: [], nextCursor: null });
  for (const course of [...first.items, ...second.items]) assert.ok(z.fromJSONSchema(dataSchemas.Course).safeParse(course).success);
});

test('course responses map levels and expose course flags without computing effective feature access', async () => {
  const english = (await get(`/${englishIds[0]}`).expect(200)).body.data;
  assert.deepEqual(Object.keys(english).sort(), ['id', 'languageCode', 'title', 'level', 'status', 'featureFlags'].sort());
  assert.equal(english.level, 'IELTS 6.5');
  assert.deepEqual(english.featureFlags, { writing: true, reading: false });
  assert.equal((await get(`/${chineseId}`).expect(200)).body.data.level, 'HSK 1');
  for (const id of [englishIds[1], englishIds[2]]) {
    assert.equal((await get(`/${id}`).expect(200)).body.data.level, 'Chưa xác định');
  }
});

test('units are ordered by position and an empty course returns an empty array', async () => {
  const units = (await get(`/${englishIds[0]}/units`).expect(200)).body.data;
  assert.deepEqual(units.map(({ courseId, title, order }) => ({ courseId, title, order })), [
    { courseId: englishIds[0], title: 'Unit 1', order: 1 },
    { courseId: englishIds[0], title: 'Unit 2', order: 2 },
  ]);
  for (const unit of units) assert.ok(z.fromJSONSchema(dataSchemas.Unit).safeParse(unit).success);
  assert.deepEqual((await get(`/${englishIds[1]}/units`).expect(200)).body.data, []);
});

test('draft, archived, unsupported and missing courses cannot be read or enrolled', async () => {
  for (const id of [...Object.values(hidden), randomUUID()]) {
    for (const suffix of ['', '/units']) assert.equal((await get(`/${id}${suffix}`).expect(404)).body.error.code, 'COURSE_NOT_FOUND');
    assert.equal((await enroll(id).expect(404)).body.error.code, 'COURSE_NOT_FOUND');
  }
  const count = await db.query('SELECT count(*)::int AS count FROM learning.learning_enrollments');
  assert.equal(count.rows[0].count, 0);
});

test('authentication and validation reject invalid inputs before database queries', async () => {
  for (const path of ['', '/languages', '/me/enrollments', `/${englishIds[0]}`, `/${englishIds[0]}/units`]) {
    await request(app).get(`${base}${path}`).expect(401);
  }
  await request(app).post(`${base}/${englishIds[0]}/enrollments`).expect(401);
  await get('', 'invalid-token').expect(401);
  for (const query of ['limit=0', 'limit=101', 'limit=invalid', 'languageCode=fr', 'cursor=invalid', 'cursor=%27%3BDROP%20TABLE', 'userId=other']) {
    assert.equal((await get(`?${query}`).expect(422)).body.error.code, 'VALIDATION_ERROR');
  }
  await get('/invalid-uuid').expect(422);
  await get('/invalid-uuid/units').expect(422);
  await enroll('invalid-uuid').expect(422);
  await get('/me/enrollments?userId=other').expect(422);
});

test('enrollment is idempotent, preserves the joined date and uses the authenticated user', async () => {
  const first = (await enroll(englishIds[0]).send({ userId: other }).expect(200)).body.data;
  assert.deepEqual(Object.keys(first).sort(), ['courseId', 'enrolledAt', 'status'].sort());
  assert.equal(first.courseId, englishIds[0]);
  assert.equal(first.status, 'enrolled');
  assert.ok(Number.isFinite(Date.parse(first.enrolledAt)));
  assert.deepEqual((await enroll(englishIds[0]).expect(200)).body.data, first);
  const rows = (await db.query('SELECT user_id, daily_goal_minutes FROM learning.learning_enrollments WHERE course_id=$1', [englishIds[0]])).rows;
  assert.deepEqual(rows, [{ user_id: learner, daily_goal_minutes: 15 }]);
});

test('simultaneous HTTP enrollment requests create only one row and return the same receipt', async () => {
  const responses = await Promise.all(Array.from({ length: 5 }, () => enroll(englishIds[1]).expect(200)));
  for (const response of responses) assert.deepEqual(response.body.data, responses[0].body.data);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_enrollments WHERE user_id=$1 AND course_id=$2',
    [learner, englishIds[1]])).rows[0].count, 1);
});

test('enrolled courses belong to the caller, retain Course shape and sort by joined date then ID', async () => {
  await enroll(chineseId, 'other').expect(200);
  await db.query("UPDATE learning.learning_enrollments SET joined_at='2026-10-03T00:00:00Z' WHERE user_id=$1", [learner]);
  const tied = (await get('/me/enrollments').expect(200)).body.data;
  assert.deepEqual(tied.map((item) => item.id), [englishIds[0], englishIds[1]]);
  await db.query("UPDATE learning.learning_enrollments SET joined_at='2026-10-04T00:00:00Z' WHERE user_id=$1 AND course_id=$2", [learner, englishIds[1]]);
  assert.deepEqual((await get('/me/enrollments').expect(200)).body.data.map((item) => item.id), [englishIds[1], englishIds[0]]);
  const others = (await get('/me/enrollments', 'other').expect(200)).body.data;
  assert.deepEqual(others.map((item) => item.id), [chineseId]);
  for (const course of [...tied, ...others]) assert.ok(z.fromJSONSchema(dataSchemas.Course).safeParse(course).success);
  assert.equal(others[0].level, 'HSK 1');
  assert.deepEqual(others[0].featureFlags, { writing: true, reading: false });
  await db.query("UPDATE learning.learning_courses SET status='archived' WHERE id=$1", [englishIds[1]]);
  await db.query("UPDATE learning.learning_languages SET enabled=false WHERE code='zh'");
  try {
    assert.deepEqual((await get('/me/enrollments').expect(200)).body.data.map((item) => item.id), [englishIds[0]]);
    assert.deepEqual((await get('/me/enrollments', 'other').expect(200)).body.data, []);
  } finally {
    await db.query("UPDATE learning.learning_courses SET status='published' WHERE id=$1", [englishIds[1]]);
    await db.query("UPDATE learning.learning_languages SET enabled=true WHERE code='zh'");
  }
});

test('an enrollment failure rolls back the inserted row and releases the transaction client', async () => {
  let released = false;
  const failingPool = {
    query: (...args) => pool.query(...args),
    async connect() {
      const client = await pool.connect();
      return {
        async query(sql, params) {
          const result = await client.query(sql, params);
          if (sql.startsWith('INSERT INTO learning.learning_enrollments')) throw new Error('Simulated enrollment failure');
          return result;
        },
        release(broken) { released = true; client.release(broken); },
      };
    },
  };
  const failingApp = createApp({ config, pool: failingPool, verifyAccessToken: async () => ({ id: learner, roles: ['learner'] }) });
  await request(failingApp).post(`${base}/${englishIds[2]}/enrollments`).set('Authorization', 'Bearer learner').expect(500);
  assert.ok(released);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_enrollments WHERE user_id=$1 AND course_id=$2',
    [learner, englishIds[2]])).rows[0].count, 0);
});
