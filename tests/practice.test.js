import assert from 'node:assert/strict';
import { after, afterEach, before, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { dataSchemas } from '../src/routes/contracts.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

const config = parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 5000 });
let db, pool, app, learner, other, outsider, importId;
const courses = {}, fixtures = {};
let position = 0;
const get = (path, token = 'learner') => request(app).get(`/api/v2/practice${path}`).set('Authorization', `Bearer ${token}`);
const post = (path, body, token = 'learner', target = app) => request(target).post(`/api/v2/practice${path}`)
  .set('Authorization', `Bearer ${token}`).send(body);
const startBody = (fixture, extra = {}) => ({ lessonId: fixture.lesson.id, contentVersion: 1, clientRequestId: randomUUID(), ...extra });
const selfBody = (fixture, skill = 'writing', extra = {}) => ({ promptId: fixture.exercises.find((e) => e.type === skill).id,
  skill, practicedAt: new Date(Date.now() - 60000).toISOString(), durationSeconds: 120, clientRequestId: randomUUID(), ...extra });

async function add(table, values) {
  const columns = Object.keys(values);
  return (await db.query(`INSERT INTO learning.${table} (${columns.join(',')})
    VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, Object.values(values))).rows[0];
}

async function lesson(language = 'en', { status = 'published', purpose = 'lesson', prerequisite,
  types = ['multiple_choice', 'ordering', 'writing', 'speaking'] } = {}) {
  const course = courses[language];
  const l = await add('learning_lessons', { course_id: course.id, unit_id: course.unitId, language_code: language,
    stable_key: randomUUID(), revision: 1, title: 'Practice test', skill: 'mixed', purpose, position: ++position,
    estimated_minutes: 5, import_id: importId, content: '{}' });
  if (prerequisite) await add('learning_lesson_prerequisites', { lesson_id: l.id, prerequisite_id: prerequisite.id, course_id: course.id });
  const exercises = [];
  for (const [i, type] of types.entries()) {
    const e = await add('learning_exercises', { lesson_id: l.id, course_id: course.id, language_code: language,
      type, skill: type === 'speaking' ? 'speaking' : 'writing', difficulty: 'basic', prompt: `Prompt ${i + 1}`,
      options: JSON.stringify(type === 'multiple_choice' ? [{ id: 'yes', text: 'Yes' }, { id: 'no', text: 'No' }]
        : type === 'ordering' ? [{ id: 'a', text: 'I' }, { id: 'b', text: 'study' }] : []),
      guidance: JSON.stringify({ vi: 'Gợi ý tiếng Việt', en: 'English hint', answer: 'private answer metadata' }),
      estimated_minutes: 1, position: i + 1 });
    if (!['writing', 'speaking'].includes(type)) await add('learning_exercise_keys', { exercise_id: e.id,
      grading: JSON.stringify(type === 'ordering' ? { acceptedSequences: [['a', 'b']] } : { answer: 'yes' }),
      explanation: 'Private answer key' });
    exercises.push(e);
  }
  if (status !== 'draft') await db.query('UPDATE learning.learning_lessons SET status=$2,published_at=now() WHERE id=$1', [l.id, status]);
  return { lesson: l, course, exercises };
}

async function counts() {
  const result = {};
  for (const table of ['learning_practice_sessions', 'learning_practice_answers', 'learning_requests', 'learning_activities', 'learning_attempts']) {
    result[table] = (await db.query(`SELECT count(*)::int AS count FROM learning.${table}`)).rows[0].count;
  }
  return result;
}

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  // PGlite có một kết nối; nối tiếp transaction để kiểm thử nhiều HTTP request.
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
  learner = (await add('learning_users', { display_name: 'Learner' })).id;
  other = (await add('learning_users', { display_name: 'Other' })).id;
  outsider = (await add('learning_users', { display_name: 'Not enrolled' })).id;
  importId = (await add('learning_content_imports', { manifest_key: 'practice-tests', manifest_hash: 'a'.repeat(64),
    authored_by: learner, reviewed_by: other, reviewed_at: new Date(), status: 'approved', source_references: '[]' })).id;
  for (const language of ['en', 'zh']) {
    await add('learning_languages', { code: language, name: language,
      capabilities: JSON.stringify({ features: { writing: true, speaking: true } }) });
    const curriculum = await add('learning_curriculum_versions', { language_code: language, framework_code: 'supplementary',
      edition: 'test', source_url: 'https://example.invalid/practice-tests', retrieved_on: '2026-10-07', source_hash: 'b'.repeat(64) });
    const course = await add('learning_courses', { curriculum_id: curriculum.id, language_code: language, slug: language,
      title: 'Practice tests', status: 'published', feature_flags: '{}' });
    const unit = await add('learning_units', { course_id: course.id, title: 'Module', position: 1 });
    courses[language] = { ...course, unitId: unit.id };
    for (const userId of [learner, other]) await add('learning_enrollments', { user_id: userId, course_id: course.id });
    fixtures[language] = await lesson(language);
  }
  fixtures.draft = await lesson('en', { status: 'draft' });
  fixtures.archived = await lesson('en', { status: 'archived' });
  fixtures.bank = await lesson('en', { purpose: 'assessment_bank' });
  fixtures.prerequisite = await lesson();
  fixtures.locked = await lesson('en', { prerequisite: fixtures.prerequisite.lesson });
  fixtures.subjective = await lesson('en', { types: ['writing', 'speaking'] });
  app = createApp({ config, pool, verifyAccessToken: async (token) => {
    const id = { learner, other, outsider }[token];
    return id ? { id, roles: ['learner'] } : null;
  } });
});

afterEach(async () => { await db.query("UPDATE learning.learning_practice_sessions SET status='abandoned' WHERE status='in_progress'"); });
after(async () => { await db?.close(); });

test('practice keeps exactly the existing service and repository functions', async () => {
  const names = ['listWritingPrompts', 'listSpeakingPrompts', 'startPracticeSession', 'getPracticeSession', 'abandonPracticeSession', 'recordSelfPractice'].sort();
  const service = await import('../src/modules/practice/practice.service.js');
  const repository = await import('../src/modules/practice/practice.repository.js');
  assert.deepEqual(Object.keys(service).sort(), names);
  assert.deepEqual(Object.keys(repository), ['createRepository']);
  assert.deepEqual(Object.keys(repository.createRepository(pool)).sort(), names);
});

test('writing/speaking prompts paginate accessible subjective exercises without leaking keys', async () => {
  for (const language of ['en', 'zh']) {
    for (const skill of ['writing', 'speaking']) {
      const expected = [fixtures[language], ...(language === 'en' ? [fixtures.prerequisite, fixtures.subjective] : [])]
        .flatMap((f) => f.exercises.filter((e) => e.type === skill).map((e) => e.id)).sort();
      const found = [];
      let cursor;
      do {
        const page = (await get(`/${skill}-prompts?courseId=${courses[language].id}&limit=1${cursor ? `&cursor=${cursor}` : ''}`).expect(200)).body.data;
        for (const prompt of page.items) {
          assert.ok(z.fromJSONSchema(dataSchemas.PracticePrompt).safeParse(prompt).success);
          assert.equal(prompt.skill, skill);
          assert.equal(prompt.guidance, 'Gợi ý tiếng Việt');
          found.push(prompt.id);
        }
        assert.ok(!JSON.stringify(page).includes('private'));
        cursor = page.nextCursor;
      } while (cursor);
      assert.deepEqual(found, expected);
    }
  }
});

test('prompt access requires enrollment, active user, a published course and enabled features', async () => {
  const path = `/writing-prompts?courseId=${courses.en.id}`;
  assert.equal((await get(path, 'outsider').expect(403)).body.error.code, 'ENROLLMENT_REQUIRED');
  await get(`/speaking-prompts?courseId=${randomUUID()}`).expect(404);
  await db.query("UPDATE learning.learning_users SET status='suspended' WHERE id=$1", [learner]);
  try { await get(path).expect(403); } finally { await db.query("UPDATE learning.learning_users SET status='active' WHERE id=$1", [learner]); }
  await db.query("UPDATE learning.learning_courses SET status='archived' WHERE id=$1", [courses.en.id]);
  try { await get(path).expect(404); } finally { await db.query("UPDATE learning.learning_courses SET status='published' WHERE id=$1", [courses.en.id]); }
  await db.query("UPDATE learning.learning_languages SET capabilities='{}' WHERE code='en'");
  try {
    assert.equal((await get(path).expect(403)).body.error.code, 'FEATURE_DISABLED');
    await post('/sessions', startBody(fixtures.en)).expect(403);
    await post('/self-practice', selfBody(fixtures.en)).expect(403);
  } finally { await db.query(`UPDATE learning.learning_languages SET capabilities=$1 WHERE code='en'`, [{ features: { writing: true, speaking: true } }]); }
  await db.query('UPDATE learning.learning_courses SET feature_flags=$2 WHERE id=$1', [courses.en.id, { speaking: false }]);
  try { await get(`/speaking-prompts?courseId=${courses.en.id}`).expect(403); }
  finally { await db.query("UPDATE learning.learning_courses SET feature_flags='{}' WHERE id=$1", [courses.en.id]); }
});

test('start and resume keep a single open session and replay requests without duplicate writes', async () => {
  for (const language of ['en', 'zh']) {
    const f = fixtures[language], body = startBody(f);
    const first = (await post('/sessions', body).expect(200)).body.data;
    assert.ok(z.fromJSONSchema(dataSchemas.PracticeSession).safeParse(first).success);
    assert.deepEqual(first.exerciseIds, f.exercises.filter((e) => ['ordering', 'multiple_choice'].includes(e.type)).map((e) => e.id));
    assert.equal(first.totalCount, 2);
    assert.deepEqual(first.answeredExerciseIds, []);
    assert.equal(first.correctCount, 0);
    assert.equal(first.status, 'in_progress');
    assert.deepEqual((await post('/sessions', body).expect(200)).body.data, first);
    assert.deepEqual((await post('/sessions', startBody(f)).expect(200)).body.data, first);
    assert.deepEqual((await get(`/sessions/${first.id}`).expect(200)).body.data, first);
    const rows = (await db.query('SELECT count(*)::int AS count FROM learning.learning_practice_sessions WHERE lesson_id=$1 AND user_id=$2', [f.lesson.id, learner])).rows;
    assert.equal(rows[0].count, 1);
    assert.equal((await post('/sessions', { ...body, contentVersion: 2 }).expect(409)).body.error.code, 'REQUEST_CONFLICT');
    assert.equal((await post('/sessions', startBody(f, { contentVersion: 2 })).expect(409)).body.error.code, 'CONTENT_VERSION_CONFLICT');
  }
});

test('multiple HTTP starts restore the same session for the same user and lesson', async () => {
  const f = await lesson();
  const responses = await Promise.all(Array.from({ length: 5 }, () => post('/sessions', startBody(f)).expect(200)));
  for (const response of responses) assert.deepEqual(response.body.data, responses[0].body.data);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_practice_sessions WHERE lesson_id=$1', [f.lesson.id])).rows[0].count, 1);
});

test('session start rejects hidden, locked, missing, unenrolled and subjective-only lessons atomically', async () => {
  const before = await counts();
  for (const f of [fixtures.draft, fixtures.archived, fixtures.bank]) await post('/sessions', startBody(f)).expect(404);
  await post('/sessions', startBody(fixtures.en, { lessonId: randomUUID() })).expect(404);
  assert.equal((await post('/sessions', startBody(fixtures.locked)).expect(403)).body.error.code, 'LESSON_LOCKED');
  await post('/sessions', startBody(fixtures.en), 'outsider').expect(403);
  assert.equal((await post('/sessions', startBody(fixtures.subjective)).expect(422)).body.error.code, 'NO_PRACTICE_EXERCISES');
  assert.deepEqual(await counts(), before);
});

test('session ownership, abandonment and starting again preserve old history', async () => {
  const f = await lesson(), body = startBody(f);
  const session = (await post('/sessions', body).expect(200)).body.data;
  for (const token of ['other', 'outsider']) {
    await get(`/sessions/${session.id}`, token).expect(404);
    await post(`/sessions/${session.id}/abandon`, undefined, token).expect(404);
  }
  const abandoned = (await post(`/sessions/${session.id}/abandon`).expect(200)).body.data;
  assert.equal(abandoned.status, 'abandoned');
  assert.deepEqual((await post(`/sessions/${session.id}/abandon`).expect(200)).body.data, abandoned);
  // Retry mạng trả receipt cũ, không mở lại phiên đã đóng.
  assert.deepEqual((await post('/sessions', body).expect(200)).body.data, session);
  const next = (await post('/sessions', startBody(f)).expect(200)).body.data;
  assert.notEqual(next.id, session.id);
  assert.equal((await get(`/sessions/${session.id}`).expect(200)).body.data.status, 'abandoned');
});

test('session progress uses first answers only; retries cannot inflate the original score', async () => {
  const f = await lesson(), session = (await post('/sessions', startBody(f)).expect(200)).body.data;
  const answer = async (index, value, extra = {}) => (await request(app).post(`/api/v2/exercises/${f.exercises[index].id}/attempts`)
    .set('Authorization', 'Bearer learner').send({ sessionId: session.id, contentVersion: 1, value, clientRequestId: randomUUID(), ...extra }).expect(200)).body.data;
  const first = await answer(0, 'no');
  const partial = (await get(`/sessions/${session.id}`).expect(200)).body.data;
  assert.equal(partial.status, 'in_progress');
  assert.deepEqual(partial.answeredExerciseIds, [f.exercises[0].id]);
  await answer(1, ['a', 'b']);
  const complete = (await get(`/sessions/${session.id}`).expect(200)).body.data;
  assert.equal(complete.status, 'completed');
  assert.equal(complete.correctCount, 1);
  assert.equal(complete.answeredExerciseIds.length, 2);
  await answer(0, 'yes', { retryOfAnswerId: first.answerId });
  assert.deepEqual((await get(`/sessions/${session.id}`).expect(200)).body.data, complete);
  assert.equal((await post(`/sessions/${session.id}/abandon`).expect(409)).body.error.code, 'SESSION_CLOSED');
  const progress = (await db.query('SELECT attempt_count, best_correct, total_items FROM learning.learning_lesson_progress WHERE lesson_id=$1 AND user_id=$2', [f.lesson.id, learner])).rows[0];
  assert.deepEqual(progress, { attempt_count: 1, best_correct: 1, total_items: 2 });
});

test('access checks run before replaying an existing start or self-practice receipt', async () => {
  const f = await lesson(), body = startBody(f), self = selfBody(f);
  const session = (await post('/sessions', body).expect(200)).body.data;
  await post('/self-practice', self).expect(200);
  await db.query("UPDATE learning.learning_users SET status='suspended' WHERE id=$1", [learner]);
  try {
    await post('/sessions', body).expect(403);
    await post('/self-practice', self).expect(403);
    await get(`/sessions/${session.id}`).expect(403);
    await post(`/sessions/${session.id}/abandon`).expect(403);
  } finally { await db.query("UPDATE learning.learning_users SET status='active' WHERE id=$1", [learner]); }
});

test('self-practice records actual activity, replays safely and never creates a grade or completion', async () => {
  for (const language of ['en', 'zh']) {
    const f = await lesson(language);
    for (const skill of ['writing', 'speaking']) {
      const body = selfBody(f, skill), before = await counts();
      const receipt = (await post('/self-practice', body).expect(200)).body.data;
      assert.equal(receipt.status, 'recorded');
      assert.deepEqual((await post('/self-practice', body).expect(200)).body.data, receipt);
      const after = await counts();
      assert.equal(after.learning_activities, before.learning_activities + 1);
      assert.equal(after.learning_requests, before.learning_requests + 1);
      assert.equal(after.learning_attempts, before.learning_attempts);
      const activity = (await db.query('SELECT user_id, exercise_id, occurred_at, metadata FROM learning.learning_activities WHERE id=$1', [receipt.id])).rows[0];
      assert.equal(activity.user_id, learner);
      assert.equal(activity.exercise_id, body.promptId);
      assert.equal(activity.occurred_at.toISOString(), body.practicedAt);
      assert.deepEqual(activity.metadata, { skill, durationSeconds: body.durationSeconds });
      assert.equal((await post('/self-practice', { ...body, durationSeconds: 121 }).expect(409)).body.error.code, 'REQUEST_CONFLICT');
    }
    const progress = (await db.query('SELECT attempt_count, best_correct, total_items, completed_at, self_practiced_at FROM learning.learning_lesson_progress WHERE lesson_id=$1 AND user_id=$2', [f.lesson.id, learner])).rows[0];
    assert.equal(progress.attempt_count, 0);
    assert.equal(progress.best_correct, 0);
    assert.equal(progress.total_items, 0);
    assert.equal(progress.completed_at, null);
    assert.ok(progress.self_practiced_at);
  }
});

test('self-practice rejects mismatched prompts, objective items, hidden lessons and future timestamps', async () => {
  const before = await counts(), body = selfBody(fixtures.en);
  await post('/self-practice', { ...body, skill: 'speaking' }).expect(404);
  await post('/self-practice', { ...body, promptId: fixtures.en.exercises[0].id }).expect(404);
  await post('/self-practice', { ...body, promptId: randomUUID() }).expect(404);
  await post('/self-practice', { ...body, practicedAt: new Date(Date.now() + 86400000).toISOString() }).expect(422);
  for (const f of [fixtures.draft, fixtures.archived, fixtures.bank]) await post('/self-practice', selfBody(f)).expect(404);
  await post('/self-practice', selfBody(fixtures.locked)).expect(403);
  await post('/self-practice', body, 'outsider').expect(403);
  assert.deepEqual(await counts(), before);
});

test('HTTP authentication and validation reject malformed or client-controlled data before writes', async () => {
  const before = await counts();
  await request(app).post('/api/v2/practice/sessions').send(startBody(fixtures.en)).expect(401);
  await request(app).get(`/api/v2/practice/writing-prompts?courseId=${courses.en.id}`).expect(401);
  await get(`/writing-prompts?courseId=${courses.en.id}&cursor=invalid`).expect(422);
  await get(`/speaking-prompts?courseId=${courses.en.id}&limit=101`).expect(422);
  await get('/sessions/invalid').expect(422);
  await post('/sessions/invalid/abandon').expect(422);
  for (const extra of [{ userId: other }, { exerciseIds: [] }, { contentVersion: 0 }, { clientRequestId: '' }]) {
    await post('/sessions', startBody(fixtures.en, extra)).expect(422);
  }
  for (const extra of [{ score: 100 }, { is_correct: true }, { durationSeconds: -1 }, { practicedAt: 'invalid' }, { skill: 'reading' }]) {
    await post('/self-practice', selfBody(fixtures.en, 'writing', extra)).expect(422);
  }
  assert.deepEqual(await counts(), before);
});

test('write or receipt failures roll back sessions, self-practice activity and idempotency receipts', async () => {
  const f = await lesson();
  for (const failingSql of ['INSERT INTO learning.learning_activities', 'UPDATE learning.learning_requests SET response']) {
    const failingPool = {
      query: (...args) => pool.query(...args),
      async connect() {
        const client = await pool.connect();
        return { async query(sql, params) {
          if (sql.startsWith(failingSql)) throw new Error('Simulated write failure');
          return client.query(sql, params);
        }, release(broken) { client.release(broken); } };
      },
    };
    const failingApp = createApp({ config, pool: failingPool, verifyAccessToken: async () => ({ id: learner, roles: ['learner'] }) });
    const before = await counts();
    await post('/self-practice', selfBody(f), 'learner', failingApp).expect(500);
    assert.deepEqual(await counts(), before);
    if (failingSql.startsWith('UPDATE')) {
      await post('/sessions', startBody(f), 'learner', failingApp).expect(500);
      assert.deepEqual(await counts(), before);
    }
  }
});

test('resume returns current progress while a retry of the original request returns its saved receipt', async () => {
  const f = await lesson(), body = startBody(f, { lessonId: f.lesson.id.toUpperCase() });
  const initial = (await post('/sessions', body).expect(200)).body.data;
  await request(app).post(`/api/v2/exercises/${f.exercises[0].id}/attempts`)
    .set('Authorization', 'Bearer learner').send({ sessionId: initial.id, contentVersion: 1,
      value: 'yes', clientRequestId: randomUUID() }).expect(200);
  const current = (await post('/sessions', startBody(f)).expect(200)).body.data;
  assert.equal(current.id, initial.id);
  assert.deepEqual(current.answeredExerciseIds, [f.exercises[0].id]);
  assert.equal(current.correctCount, 1);
  assert.deepEqual((await post('/sessions', { ...body, lessonId: f.lesson.id }).expect(200)).body.data, initial);
  assert.deepEqual((await get(`/sessions/${initial.id.toUpperCase()}`).expect(200)).body.data, current);
});

test('different learners can reuse a request ID without sharing sessions or self-practice receipts', async () => {
  const f = await lesson(), body = startBody(f), self = selfBody(f);
  const first = (await post('/sessions', body).expect(200)).body.data;
  const second = (await post('/sessions', body, 'other').expect(200)).body.data;
  assert.notEqual(first.id, second.id);
  await get(`/sessions/${first.id}`, 'other').expect(404);
  await get(`/sessions/${second.id}`).expect(404);
  const firstReceipt = (await post('/self-practice', self).expect(200)).body.data;
  const secondReceipt = (await post('/self-practice', self, 'other').expect(200)).body.data;
  assert.notEqual(firstReceipt.id, secondReceipt.id);
  assert.deepEqual((await post('/self-practice', self, 'other').expect(200)).body.data, secondReceipt);
  assert.equal((await db.query(`SELECT count(*)::int AS count FROM learning.learning_activities
    WHERE id IN ($1, $2)`, [firstReceipt.id, secondReceipt.id])).rows[0].count, 2);
});

test('abandoned sessions reject new answers and retries without changing saved history', async () => {
  const f = await lesson(), session = (await post('/sessions', startBody(f)).expect(200)).body.data;
  const answer = { sessionId: session.id, contentVersion: 1, value: 'yes', clientRequestId: randomUUID() };
  const first = (await request(app).post(`/api/v2/exercises/${f.exercises[0].id}/attempts`)
    .set('Authorization', 'Bearer learner').send(answer).expect(200)).body.data;
  const abandoned = (await post(`/sessions/${session.id}/abandon`).expect(200)).body.data;
  const before = await counts();
  await request(app).post(`/api/v2/exercises/${f.exercises[1].id}/attempts`)
    .set('Authorization', 'Bearer learner').send({ ...answer, value: ['a', 'b'], clientRequestId: randomUUID() }).expect(409);
  await request(app).post(`/api/v2/exercises/${f.exercises[0].id}/attempts`)
    .set('Authorization', 'Bearer learner').send({ ...answer, retryOfAnswerId: first.answerId, clientRequestId: randomUUID() }).expect(409);
  assert.deepEqual(await counts(), before);
  assert.deepEqual((await get(`/sessions/${session.id}`).expect(200)).body.data, abandoned);
  const next = (await post('/sessions', startBody(f)).expect(200)).body.data;
  assert.notEqual(next.id, session.id);
  assert.deepEqual(next.answeredExerciseIds, []);
});

test('completing a prerequisite unlocks prompts, sessions and self-practice for that learner only', async () => {
  const prerequisite = await lesson(), locked = await lesson('en', { prerequisite: prerequisite.lesson });
  const path = `/writing-prompts?courseId=${courses.en.id}&limit=100`;
  const promptId = locked.exercises.find((e) => e.type === 'writing').id;
  assert.ok(!(await get(path).expect(200)).body.data.items.some((p) => p.id === promptId));
  await post('/sessions', startBody(locked)).expect(403);
  await post('/self-practice', selfBody(locked)).expect(403);
  const session = (await post('/sessions', startBody(prerequisite)).expect(200)).body.data;
  for (const [i, value] of [[0, 'yes'], [1, ['a', 'b']]]) {
    await request(app).post(`/api/v2/exercises/${prerequisite.exercises[i].id}/attempts`)
      .set('Authorization', 'Bearer learner').send({ sessionId: session.id, contentVersion: 1,
        value, clientRequestId: randomUUID() }).expect(200);
  }
  assert.ok((await get(path).expect(200)).body.data.items.some((p) => p.id === promptId));
  await post('/sessions', startBody(locked)).expect(200);
  await post('/self-practice', selfBody(locked)).expect(200);
  assert.ok(!(await get(path, 'other').expect(200)).body.data.items.some((p) => p.id === promptId));
  await post('/sessions', startBody(locked), 'other').expect(403);
});

test('disabling a language or a course skill blocks session reads, cancellation and receipt replay', async () => {
  const f = await lesson(), body = startBody(f), self = selfBody(f);
  const session = (await post('/sessions', body).expect(200)).body.data;
  await post('/self-practice', self).expect(200);
  for (const disabled of ['language', 'skill']) {
    if (disabled === 'language') await db.query("UPDATE learning.learning_languages SET enabled=false WHERE code='en'");
    else await db.query('UPDATE learning.learning_courses SET feature_flags=$2 WHERE id=$1', [courses.en.id, { writing: false }]);
    try {
      const status = disabled === 'language' ? 404 : 403;
      const before = await counts();
      await get(`/sessions/${session.id}`).expect(status);
      await post(`/sessions/${session.id}/abandon`).expect(status);
      await post('/sessions', body).expect(status);
      await post('/self-practice', self).expect(status);
      assert.deepEqual(await counts(), before);
    } finally {
      await db.query("UPDATE learning.learning_languages SET enabled=true WHERE code='en'");
      await db.query("UPDATE learning.learning_courses SET feature_flags='{}' WHERE id=$1", [courses.en.id]);
    }
  }
  assert.equal((await get(`/sessions/${session.id}`).expect(200)).body.data.status, 'in_progress');
});

test('self-practice handles duration boundaries and equivalent timestamp/UUID payloads idempotently', async () => {
  const f = await lesson();
  for (const durationSeconds of [0, 86400]) {
    const body = selfBody(f, 'writing', { durationSeconds, practicedAt: '2026-01-01T00:00:00Z' });
    const receipt = (await post('/self-practice', body).expect(200)).body.data;
    const before = await counts();
    assert.deepEqual((await post('/self-practice', { ...body, promptId: body.promptId.toUpperCase(),
      practicedAt: '2026-01-01T07:00:00+07:00' }).expect(200)).body.data, receipt);
    assert.deepEqual(await counts(), before);
    await post('/self-practice', { ...body, durationSeconds: 86401, clientRequestId: randomUUID() }).expect(422);
  }
});
