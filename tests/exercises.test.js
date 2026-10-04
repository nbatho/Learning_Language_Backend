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
const base = '/api/v2/exercises';
let db, pool, app, learner, other, outsider, importId;
const courses = {}, fixtures = {};
let position = 0;
const get = (path, token = 'learner') => request(app).get(`${base}${path}`).set('Authorization', `Bearer ${token}`);
const post = (path, body, token = 'learner', target = app) => request(target).post(`${base}${path}`)
  .set('Authorization', `Bearer ${token}`).send(body);
const answerBody = (session, value, extra = {}) => ({ sessionId: session.id, contentVersion: 1, value,
  clientRequestId: `answer-${randomUUID()}`, ...extra });
const batchBody = (fixture, extra = {}) => ({ contentVersion: 1, clientRequestId: `batch-${randomUUID()}`,
  answers: fixture.exercises.filter((exercise) => !['speaking', 'writing', 'handwriting'].includes(exercise.type))
    .map((exercise) => ({ exerciseId: exercise.id, value: exercise.type === 'ordering' ? ['t1', 't2', 't3'] : 'o1' })), ...extra });

async function add(table, values) {
  const columns = Object.keys(values);
  return (await db.query(`INSERT INTO learning.${table} (${columns.join(',')})
    VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, Object.values(values))).rows[0];
}

async function lesson(language = 'en', { status = 'published', purpose = 'lesson', prerequisite, types = ['multiple_choice', 'ordering'], badKey = false } = {}) {
  const course = courses[language];
  const l = await add('learning_lessons', { course_id: course.id, unit_id: course.unitId, language_code: language,
    stable_key: randomUUID(), revision: 1, title: 'Exercise test', skill: 'mixed', purpose, position: ++position,
    estimated_minutes: 5, import_id: importId, content: JSON.stringify({ stimuli: [] }) });
  if (prerequisite) await add('learning_lesson_prerequisites', { lesson_id: l.id, prerequisite_id: prerequisite.id, course_id: course.id });
  const exercises = [];
  for (const [i, type] of types.entries()) {
    const e = await add('learning_exercises', { lesson_id: l.id, course_id: course.id, language_code: language,
      type, skill: type === 'speaking' ? 'speaking' : 'writing', difficulty: 'basic', prompt: `Question ${i + 1}`,
      options: JSON.stringify(type === 'ordering' ? [
        { id: 't1', text: language === 'zh' ? '我' : 'I', pinyin: language === 'zh' ? 'wǒ' : null },
        { id: 't2', text: language === 'zh' ? '学习' : 'study' }, { id: 't3', text: language === 'zh' ? '中文' : 'English' },
      ] : type === 'speaking' ? [] : [
        { id: 'o1', text: 'Yes', correct: true, answer: 'private option metadata' }, { id: 'o2', text: 'No', pinyin: null },
      ]), guidance: JSON.stringify({ vi: 'Gợi ý tiếng Việt', en: 'English hint', pinyin: 'hidden complete sentence', answer: 'hidden answer' }),
      estimated_minutes: 1, position: i + 1 });
    if (type !== 'speaking') await add('learning_exercise_keys', { exercise_id: e.id,
      grading: JSON.stringify(badKey ? { acceptedSequences: [['unknown']] } : type === 'ordering'
        ? { acceptedSequences: [['t1', 't2', 't3'], ['t3', 't2', 't1']], ...(language === 'zh' ? { correctSentence: '我学习中文。' } : {}) }
        : { answer: 'o1' }), explanation: 'Private explanation, released only after submission',
      normalization_policy: JSON.stringify({ trim: true, caseFold: true, stripDiacritics: true }) });
    exercises.push(e);
  }
  if (status !== 'draft') await db.query('UPDATE learning.learning_lessons SET status=$2,published_at=now() WHERE id=$1', [l.id, status]);
  return { lesson: l, course, exercises };
}

async function session(fixture, userId = learner) {
  return add('learning_practice_sessions', { user_id: userId, course_id: fixture.course.id, lesson_id: fixture.lesson.id,
    content_version: 1, client_request_id: randomUUID(), payload_hash: 'a'.repeat(64) });
}

async function counts() {
  const result = {};
  for (const table of ['learning_requests', 'learning_attempts', 'learning_practice_answers', 'learning_activities']) {
    result[table] = (await db.query(`SELECT count(*)::int AS count FROM learning.${table}`)).rows[0].count;
  }
  return result;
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
  learner = (await add('learning_users', { display_name: 'Learner' })).id;
  other = (await add('learning_users', { display_name: 'Other learner' })).id;
  outsider = (await add('learning_users', { display_name: 'Not enrolled' })).id;
  importId = (await add('learning_content_imports', { manifest_key: 'exercise-tests', manifest_hash: 'b'.repeat(64),
    authored_by: learner, reviewed_by: other, reviewed_at: new Date(), status: 'approved', source_references: '[]' })).id;
  for (const language of ['en', 'zh']) {
    await add('learning_languages', { code: language, name: language, capabilities: JSON.stringify({ features: { writing: true, speaking: true } }) });
    const curriculum = await add('learning_curriculum_versions', { language_code: language, framework_code: 'supplementary',
      edition: 'test', source_url: 'https://example.invalid/exercise-tests', retrieved_on: '2026-10-04', source_hash: 'c'.repeat(64) });
    const course = await add('learning_courses', { curriculum_id: curriculum.id, language_code: language, slug: language,
      title: 'Exercise tests', status: 'published', feature_flags: JSON.stringify({ writing: true, speaking: true }) });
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
  fixtures.mixed = await lesson('en', { types: ['multiple_choice', 'ordering', 'speaking'] });
  fixtures.subjective = await lesson('en', { types: ['speaking'] });
  fixtures.unsupported = await lesson('en', { types: ['matching'] });
  fixtures.badKey = await lesson('en', { types: ['ordering'], badKey: true });
  app = createApp({ config, pool, verifyAccessToken: async (token) => {
    const id = { learner, other, outsider }[token];
    return id ? { id, roles: ['learner'] } : null;
  } });
});

afterEach(async () => {
  await db.query("UPDATE learning.learning_practice_sessions SET status='abandoned' WHERE status='in_progress'");
});
after(async () => { await db?.close(); });

test('exercises retain their original service exports and repository function signatures', async () => {
  const service = await import('../src/modules/exercises/exercises.service.js');
  const repository = await import('../src/modules/exercises/exercises.repository.js');
  assert.deepEqual(Object.keys(service).sort(), ['listLessonExercises', 'getExercise', 'submitAnswer', 'submitLessonAttempt', 'getAttempt'].sort());
  assert.deepEqual(Object.keys(repository), ['createRepository']);
  for (const name of Object.keys(service)) assert.equal(typeof repository.createRepository(pool)[name], 'function');
});

test('GET exercises returns ordered public DTOs without keys, transcripts or private guidance metadata', async () => {
  const f = fixtures.en;
  const response = (await get(`/lessons/${f.lesson.id}`).expect(200)).body.data;
  assert.deepEqual(response.map((e) => e.id), f.exercises.map((e) => e.id));
  for (const e of response) {
    assert.ok(z.fromJSONSchema(dataSchemas.Exercise).safeParse(e).success);
    assert.equal(e.guidance, 'Gợi ý tiếng Việt');
  }
  assert.deepEqual(response[0].options, [{ id: 'o1', text: 'Yes' }, { id: 'o2', text: 'No' }]);
  assert.ok(!JSON.stringify(response).includes('hidden'));
  assert.ok(!JSON.stringify(response).includes('Private explanation'));
  assert.ok(!JSON.stringify(response).includes('acceptedSequences'));
  assert.ok(!JSON.stringify(response).includes('correctSentence'));
  assert.deepEqual((await get(`/${f.exercises[0].id}`).expect(200)).body.data, response[0]);
  await db.query("UPDATE learning.learning_users SET explanation_locale='en' WHERE id=$1", [learner]);
  try { assert.equal((await get(`/${f.exercises[0].id}`).expect(200)).body.data.guidance, 'English hint'); }
  finally { await db.query("UPDATE learning.learning_users SET explanation_locale='vi' WHERE id=$1", [learner]); }
  const chinese = (await get(`/${fixtures.zh.exercises[1].id}`).expect(200)).body.data;
  assert.equal(chinese.options[0].pinyin, 'wǒ');
  assert.equal((await get(`/${fixtures.subjective.exercises[0].id}`).expect(200)).body.data.type, 'other');
});

test('anonymous, invalid and unenrolled users cannot read or submit exercises', async () => {
  const f = fixtures.en;
  await request(app).get(`${base}/lessons/${f.lesson.id}`).expect(401);
  await get(`/${f.exercises[0].id}`, 'invalid').expect(401);
  await request(app).post(`${base}/lessons/${f.lesson.id}/attempts`).send(batchBody(f)).expect(401);
  await request(app).post(`${base}/${f.exercises[0].id}/attempts`).send(answerBody({ id: randomUUID() }, 'o1')).expect(401);
  await get(`/lessons/${f.lesson.id}`, 'outsider').expect(403);
  await get(`/${f.exercises[0].id}`, 'outsider').expect(403);
  const before = await counts();
  assert.equal((await post(`/lessons/${f.lesson.id}/attempts`, batchBody(f), 'outsider').expect(403)).body.error.code, 'ENROLLMENT_REQUIRED');
  assert.deepEqual(await counts(), before);
});

test('draft, archived, assessment-bank and missing lessons remain inaccessible', async () => {
  for (const f of [fixtures.draft, fixtures.archived, fixtures.bank]) {
    await get(`/lessons/${f.lesson.id}`).expect(404);
    await get(`/${f.exercises[0].id}`).expect(404);
    await post(`/lessons/${f.lesson.id}/attempts`, batchBody(f)).expect(404);
  }
  await get(`/${randomUUID()}`).expect(404);
  await get(`/lessons/${randomUUID()}`).expect(404);
  await get(`/attempts/${randomUUID()}`).expect(404);
});

test('prerequisite completion unlocks a lesson and disabled language/course features still deny access', async () => {
  const f = fixtures.locked;
  assert.equal((await get(`/lessons/${f.lesson.id}`).expect(403)).body.error.code, 'LESSON_LOCKED');
  await post(`/lessons/${f.lesson.id}/attempts`, batchBody(f)).expect(403);
  await post(`/lessons/${fixtures.prerequisite.lesson.id}/attempts`, batchBody(fixtures.prerequisite)).expect(200);
  await get(`/lessons/${f.lesson.id}`).expect(200);
  await db.query("UPDATE learning.learning_courses SET feature_flags='{}' WHERE id=$1", [courses.en.id]);
  try { await get(`/lessons/${f.lesson.id}`).expect(200); }
  finally { await db.query(`UPDATE learning.learning_courses SET feature_flags='{"writing":true,"speaking":true}' WHERE id=$1`, [courses.en.id]); }
  await db.query(`UPDATE learning.learning_courses SET feature_flags='{"writing":false}' WHERE id=$1`, [courses.en.id]);
  try {
    assert.equal((await get(`/${f.exercises[0].id}`).expect(403)).body.error.code, 'FEATURE_DISABLED');
    await post(`/lessons/${f.lesson.id}/attempts`, batchBody(f)).expect(403);
  } finally { await db.query(`UPDATE learning.learning_courses SET feature_flags='{"writing":true,"speaking":true}' WHERE id=$1`, [courses.en.id]); }
  await db.query(`UPDATE learning.learning_languages SET capabilities='{"features":{"writing":false,"speaking":true}}' WHERE code='en'`);
  try { await get(`/lessons/${f.lesson.id}`).expect(403); }
  finally { await db.query(`UPDATE learning.learning_languages SET capabilities='{"features":{"writing":true,"speaking":true}}' WHERE code='en'`); }
  await db.query("UPDATE learning.learning_languages SET enabled=false WHERE code='en'");
  try { await get(`/lessons/${f.lesson.id}`).expect(404); }
  finally { await db.query("UPDATE learning.learning_languages SET enabled=true WHERE code='en'"); }
  await db.query("UPDATE learning.learning_courses SET status='archived' WHERE id=$1", [courses.en.id]);
  try { await get(`/lessons/${f.lesson.id}`).expect(404); }
  finally { await db.query("UPDATE learning.learning_courses SET status='published' WHERE id=$1", [courses.en.id]); }
});

for (const language of ['en', 'zh']) {
  test(`${language}: server grades each question, completes only a full session, and retries preserve first-answer scores`, async () => {
    const f = await lesson(language), s = await session(f);
    const mc = f.exercises[0], ordering = f.exercises[1];
    const body = answerBody(s, 'o2', { clientRequestId: `readable-network-id-${randomUUID()}` });
    const first = (await post(`/${mc.id}/attempts`, body).expect(200)).body.data;
    assert.equal(first.correct, false);
    assert.equal(first.sessionStatus, 'in_progress');
    assert.equal(first.answeredCount, 1);
    assert.equal(first.totalCount, 2);
    assert.ok(z.fromJSONSchema(dataSchemas.AnswerResult).safeParse(first).success);
    assert.equal((await db.query('SELECT completed_at,attempt_count FROM learning.learning_lesson_progress WHERE user_id=$1 AND lesson_id=$2',
      [learner, f.lesson.id])).rows[0].completed_at, null);
    const beforeReplay = await counts();
    assert.deepEqual((await post(`/${mc.id}/attempts`, body).expect(200)).body.data, first);
    assert.deepEqual(await counts(), beforeReplay);
    const last = (await post(`/${ordering.id}/attempts`, answerBody(s, ['t1', 't2', 't3'])).expect(200)).body.data;
    assert.equal(last.correct, true);
    assert.equal(last.completedSentence, language === 'zh' ? '我学习中文。' : 'I study English');
    assert.equal(last.sessionStatus, 'completed');
    assert.equal(last.answeredCount, 2);
    const retry = (await post(`/${mc.id}/attempts`, answerBody(s, 'o1', { retryOfAnswerId: first.answerId })).expect(200)).body.data;
    assert.equal(retry.correct, true);
    assert.equal(retry.answeredCount, 2);
    const progress = (await db.query('SELECT attempt_count,best_correct,total_items FROM learning.learning_lesson_progress WHERE user_id=$1 AND lesson_id=$2',
      [learner, f.lesson.id])).rows[0];
    assert.deepEqual(progress, { attempt_count: 1, best_correct: 1, total_items: 2 });
    assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_attempts WHERE lesson_id=$1', [f.lesson.id])).rows[0].count, 0);
    assert.deepEqual((await post(`/${mc.id}/attempts`, body).expect(200)).body.data, first);
    await post(`/${mc.id}/attempts`, answerBody(s, 'o1')).expect(409);
    await post(`/${mc.id}/attempts`, answerBody(s, 'o1', { retryOfAnswerId: first.answerId })).expect(409);
    await post(`/${mc.id}/attempts`, answerBody(s, 'o1', { retryOfAnswerId: retry.answerId })).expect(200);
  });
}

test('single answers reject wrong option/token IDs, duplicates, incomplete orders and stale versions without writes', async () => {
  const f = fixtures.en, s = await session(f), before = await counts();
  for (const value of ['O1', ' o1 ', 'Yes', 'unknown', ['o1']]) {
    await post(`/${f.exercises[0].id}/attempts`, answerBody(s, value)).expect(422);
  }
  for (const value of ['t1', ['t1'], ['t1', 't1', 't3'], ['t1', 't2', 'unknown'], ['t1', 't2', 't3', 'extra']]) {
    await post(`/${f.exercises[1].id}/attempts`, answerBody(s, value)).expect(422);
  }
  assert.equal((await post(`/${f.exercises[0].id}/attempts`, answerBody(s, 'o1', { contentVersion: 2 })).expect(409)).body.error.code, 'CONTENT_VERSION_CONFLICT');
  assert.deepEqual(await counts(), before);
  const alternative = (await post(`/${f.exercises[1].id}/attempts`, answerBody(s, ['t3', 't2', 't1'])).expect(200)).body.data;
  assert.equal(alternative.correct, true);
});

test('session ownership, exercise membership and retry history cannot cross users, lessons or sessions', async () => {
  const f = fixtures.en, s = await session(f), others = await session(f, other);
  await post(`/${f.exercises[0].id}/attempts`, answerBody(s, 'o1'), 'other').expect(404);
  await post(`/${f.exercises[0].id}/attempts`, answerBody({ id: randomUUID() }, 'o1')).expect(404);
  await post(`/${fixtures.zh.exercises[0].id}/attempts`, answerBody(s, 'o1')).expect(422);
  const otherAnswer = (await post(`/${f.exercises[0].id}/attempts`, answerBody(others, 'o1'), 'other').expect(200)).body.data;
  const first = (await post(`/${f.exercises[0].id}/attempts`, answerBody(s, 'o1')).expect(200)).body.data;
  await post(`/${f.exercises[0].id}/attempts`, answerBody(s, 'o1', { retryOfAnswerId: otherAnswer.answerId })).expect(404);
  await post(`/${f.exercises[1].id}/attempts`, answerBody(s, ['t1', 't2', 't3'], { retryOfAnswerId: first.answerId })).expect(404);
  await post(`/${f.exercises[0].id}/attempts`, answerBody(s, 'o1', { retryOfAnswerId: randomUUID() })).expect(404);
  await post(`/${f.exercises[0].id}/attempts`, answerBody(s, 'o1')).expect(409);
  await db.query("UPDATE learning.learning_practice_sessions SET status='abandoned' WHERE id=$1", [s.id]);
  await post(`/${f.exercises[1].id}/attempts`, answerBody(s, ['t1', 't2', 't3'])).expect(409);
});

test('single-answer idempotency conflicts on changed value, version or resource and checks access before replay', async () => {
  const f = fixtures.en, s = await session(f), body = answerBody(s, 'o1');
  const first = (await post(`/${f.exercises[0].id}/attempts`, body).expect(200)).body.data;
  const before = await counts();
  for (const changed of [{ value: 'o2' }, { contentVersion: 2 }, { retryOfAnswerId: first.answerId }]) {
    assert.equal((await post(`/${f.exercises[0].id}/attempts`, { ...body, ...changed }).expect(409)).body.error.code, 'REQUEST_CONFLICT');
  }
  await post(`/${f.exercises[1].id}/attempts`, { ...body, value: ['t1', 't2', 't3'] }).expect(409);
  assert.deepEqual(await counts(), before);
  await db.query(`UPDATE learning.learning_courses SET feature_flags='{"writing":false}' WHERE id=$1`, [courses.en.id]);
  try { await post(`/${f.exercises[0].id}/attempts`, body).expect(403); }
  finally { await db.query(`UPDATE learning.learning_courses SET feature_flags='{"writing":true,"speaking":true}' WHERE id=$1`, [courses.en.id]); }
  assert.deepEqual(await counts(), before);
});

test('simultaneous network retries write one answer; new IDs for the same first answer conflict', async () => {
  const f = fixtures.en, s = await session(f), body = answerBody(s, 'o1');
  const replies = await Promise.all(Array.from({ length: 4 }, () => post(`/${f.exercises[0].id}/attempts`, body).expect(200)));
  for (const reply of replies) assert.deepEqual(reply.body.data, replies[0].body.data);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_practice_answers WHERE session_id=$1', [s.id])).rows[0].count, 1);
  const changedIds = await Promise.all(Array.from({ length: 3 }, () => post(`/${f.exercises[1].id}/attempts`, answerBody(s, ['t1', 't2', 't3']))));
  assert.deepEqual(changedIds.map((reply) => reply.status).sort(), [200, 409, 409]);
});

for (const language of ['en', 'zh']) {
  test(`${language}: a full batch is server graded, replayed independently of answer order and visible only to its owner`, async () => {
    const f = await lesson(language), body = batchBody(f);
    body.answers[0].value = 'o2';
    const first = (await post(`/lessons/${f.lesson.id}/attempts`, body).expect(200)).body.data;
    assert.equal(first.correctItems, 1);
    assert.equal(first.totalItems, 2);
    assert.equal(first.score, 50);
    assert.ok(Number.isFinite(Date.parse(first.completedAt)));
    const before = await counts();
    const replay = (await post(`/lessons/${f.lesson.id.toUpperCase()}/attempts`, { ...body, answers: [...body.answers].reverse() }).expect(200)).body.data;
    assert.deepEqual(replay, first);
    assert.deepEqual(await counts(), before);
    const own = (await get(`/attempts/${first.attemptId}`).expect(200)).body.data;
    assert.deepEqual(own, { id: first.attemptId, lessonId: f.lesson.id, correctItems: 1, totalItems: 2, score: 50, submittedAt: first.completedAt });
    await get(`/attempts/${first.attemptId}`, 'other').expect(404);
    await get(`/attempts/${first.attemptId}`, 'outsider').expect(404);
    assert.deepEqual((await db.query('SELECT attempt_count,best_correct,total_items FROM learning.learning_lesson_progress WHERE user_id=$1 AND lesson_id=$2',
      [learner, f.lesson.id])).rows[0], { attempt_count: 1, best_correct: 1, total_items: 2 });
    assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_activities WHERE source_id=$1', [first.attemptId])).rows[0].count, 1);
  });
}

test('batch validation rejects partial, duplicate, foreign, subjective, stale and malformed answers atomically', async () => {
  const f = fixtures.en, body = batchBody(f), before = await counts();
  for (const answers of [[], body.answers.slice(0, 1), [body.answers[0], body.answers[0]],
    [body.answers[0], { exerciseId: fixtures.zh.exercises[1].id, value: ['t1', 't2', 't3'] }],
    [body.answers[0], { ...body.answers[1], value: ['t1', 't2'] }]]) {
    await post(`/lessons/${f.lesson.id}/attempts`, { ...body, answers }).expect(422);
  }
  await post(`/lessons/${f.lesson.id}/attempts`, { ...body, contentVersion: 2 }).expect(409);
  await post(`/lessons/${fixtures.subjective.lesson.id}/attempts`, batchBody(fixtures.subjective)).expect(422);
  const unsupported = await post(`/lessons/${fixtures.unsupported.lesson.id}/attempts`, batchBody(fixtures.unsupported)).expect(422);
  assert.equal(unsupported.body.error.code, 'EXERCISE_TYPE_NOT_SUPPORTED');
  const broken = await post(`/lessons/${fixtures.badKey.lesson.id}/attempts`, batchBody(fixtures.badKey)).expect(500);
  assert.equal(broken.body.error.code, 'INVALID_EXERCISE_CONTENT');
  assert.deepEqual(await counts(), before);
  const mixed = (await post(`/lessons/${fixtures.mixed.lesson.id}/attempts`, batchBody(fixtures.mixed)).expect(200)).body.data;
  assert.equal(mixed.totalItems, 2);
  assert.equal(mixed.score, 100);
});

test('batch requests conflict on changed payloads and simultaneous retries create one attempt/activity', async () => {
  const f = fixtures.en, body = batchBody(f);
  const replies = await Promise.all(Array.from({ length: 4 }, () => post(`/lessons/${f.lesson.id}/attempts`, body).expect(200)));
  for (const reply of replies) assert.deepEqual(reply.body.data, replies[0].body.data);
  const before = await counts();
  await post(`/lessons/${f.lesson.id}/attempts`, { ...body, contentVersion: 2 }).expect(409);
  await post(`/lessons/${f.lesson.id}/attempts`, { ...body, answers: [...body.answers.slice(0, 1), { ...body.answers[1], value: ['t3', 't2', 't1'] }] }).expect(409);
  await post(`/lessons/${fixtures.zh.lesson.id}/attempts`, { ...batchBody(fixtures.zh), clientRequestId: body.clientRequestId }).expect(409);
  assert.deepEqual(await counts(), before);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_activities WHERE source_id=$1', [replies[0].body.data.attemptId])).rows[0].count, 1);
});

test('batch scores round to two decimals and a new request preserves previous attempts', async () => {
  const f = await lesson('en', { types: ['multiple_choice', 'multiple_choice', 'multiple_choice'] });
  const firstBody = batchBody(f);
  firstBody.answers[1].value = 'o2';
  firstBody.answers[2].value = 'o2';
  const first = (await post(`/lessons/${f.lesson.id}/attempts`, firstBody).expect(200)).body.data;
  assert.equal(first.score, 33.33);
  assert.equal((await get(`/attempts/${first.attemptId}`).expect(200)).body.data.score, 33.33);
  const allWrong = batchBody(f);
  allWrong.answers.forEach((answer) => { answer.value = 'o2'; });
  assert.equal((await post(`/lessons/${f.lesson.id}/attempts`, allWrong).expect(200)).body.data.score, 0);
  assert.equal((await post(`/lessons/${f.lesson.id}/attempts`, batchBody(f)).expect(200)).body.data.score, 100);
  const progress = (await db.query('SELECT attempt_count,best_correct,total_items FROM learning.learning_lesson_progress WHERE lesson_id=$1 AND user_id=$2',
    [f.lesson.id, learner])).rows[0];
  assert.deepEqual(progress, { attempt_count: 3, best_correct: 3, total_items: 3 });
  assert.equal((await get(`/attempts/${first.attemptId}`).expect(200)).body.data.correctItems, 1);
});

test('request scopes let single answers and batches reuse a readable client ID without activity collisions', async () => {
  const f = fixtures.zh, s = await session(f), clientRequestId = `shared-${randomUUID()}`;
  await post(`/${f.exercises[0].id}/attempts`, answerBody(s, 'o1', { clientRequestId })).expect(200);
  await post(`/lessons/${f.lesson.id}/attempts`, batchBody(f, { clientRequestId })).expect(200);
});

test('input validation rejects client scores, unknown fields and malformed IDs before writes', async () => {
  const f = fixtures.en, s = await session(f), before = await counts();
  for (const changes of [{ is_correct: true }, { score: 100 }, { userId: other }, { sessionId: 'invalid' }, { value: {} }, { clientRequestId: '' }]) {
    await post(`/${f.exercises[0].id}/attempts`, { ...answerBody(s, 'o1'), ...changes }).expect(422);
  }
  await post('/invalid/attempts', answerBody(s, 'o1')).expect(422);
  await get('/invalid').expect(422);
  await get('/lessons/invalid').expect(422);
  await get('/attempts/invalid').expect(422);
  await post(`/lessons/${f.lesson.id}/attempts`, { ...batchBody(f), score: 100 }).expect(422);
  assert.deepEqual(await counts(), before);
});

test('an activity failure rolls back answer, automatic completion, request receipt and batch attempt', async () => {
  const f = await lesson('en', { types: ['multiple_choice'] }), s = await session(f);
  const failingPool = {
    query: (...args) => pool.query(...args),
    async connect() {
      const client = await pool.connect();
      return {
        async query(sql, params) {
          if (sql.startsWith('INSERT INTO learning.learning_activities')) throw new Error('Simulated activity failure');
          return client.query(sql, params);
        },
        release(broken) { client.release(broken); },
      };
    },
  };
  const failingApp = createApp({ config, pool: failingPool, verifyAccessToken: async () => ({ id: learner, roles: ['learner'] }) });
  const before = await counts();
  await post(`/${f.exercises[0].id}/attempts`, answerBody(s, 'o1'), 'learner', failingApp).expect(500);
  assert.deepEqual(await counts(), before);
  assert.deepEqual((await db.query('SELECT status,completed_at FROM learning.learning_practice_sessions WHERE id=$1', [s.id])).rows[0],
    { status: 'in_progress', completed_at: null });
  await post(`/lessons/${f.lesson.id}/attempts`, batchBody(f), 'learner', failingApp).expect(500);
  assert.deepEqual(await counts(), before);
});
