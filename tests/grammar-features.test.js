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

let db, app;
const ids = {};
const users = {};
const tokens = {
  learner: () => ({ id: users.learner, roles: ['learner'] }),
  outsider: () => ({ id: users.outsider, roles: ['learner'] }),
  admin: () => ({ id: users.admin, roles: ['learner', 'content_admin'] }),
};
const call = (method, path, token = 'learner', body) => {
  const req = request(app)[method](`/api/v2${path}`).set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.send(body);
};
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
const schema = (name, value) => assert.ok(z.fromJSONSchema(dataSchemas[name]).safeParse(value).success, name);
const setLanguage = (code, features) =>
  db.query(`UPDATE learning.learning_languages SET capabilities = $2 WHERE code = $1`, [
    code,
    JSON.stringify({ features }),
  ]);
const EN_FEATURES = { grammar: true, reading: true, writing: true, vocabulary: true };

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  let pending = Promise.resolve();
  const pool = {
    query: (...args) => db.query(...args),
    async connect() {
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const previous = pending;
      pending = previous.then(() => gate);
      await previous;
      return { query: (...args) => db.query(...args), release };
    },
  };
  for (const name of ['learner', 'outsider', 'admin']) {
    users[name] = (await add('learning_users', { display_name: name })).id;
  }
  const imported = await add('learning_content_imports', {
    manifest_key: 'grammar-features-tests',
    manifest_hash: 'd'.repeat(64),
    authored_by: users.admin,
    reviewed_by: users.outsider,
    reviewed_at: new Date(),
    status: 'approved',
    source_references: '[]',
  });
  await add('learning_languages', {
    code: 'en',
    name: 'English',
    capabilities: JSON.stringify({ features: EN_FEATURES }),
  });
  await add('learning_languages', {
    code: 'zh',
    name: 'Chinese',
    capabilities: JSON.stringify({ features: { grammar: false } }),
  });
  const curriculum = await add('learning_curriculum_versions', {
    language_code: 'en',
    framework_code: 'supplementary',
    edition: 'test',
    source_url: 'https://example.invalid/grammar-tests',
    retrieved_on: '2026-11-26',
    source_hash: 'e'.repeat(64),
  });
  const course = await add('learning_courses', {
    curriculum_id: curriculum.id,
    language_code: 'en',
    slug: 'grammar-course',
    title: 'Grammar course',
    status: 'published',
    feature_flags: '{}',
  });
  ids.course = course.id;
  await add('learning_enrollments', { user_id: users.learner, course_id: course.id });
  const point = await add('learning_grammar_points', {
    language_code: 'en',
    stable_key: 'present-perfect',
    title: 'Present perfect',
    difficulty: 'intermediate',
    explanation: 'have + past participle',
    import_id: imported.id,
  });
  ids.point = point.id;
  ids.basicPoint = (
    await add('learning_grammar_points', {
      language_code: 'en',
      stable_key: 'articles',
      title: 'Articles',
      difficulty: 'basic',
      explanation: 'a, an, the',
      import_id: imported.id,
    })
  ).id;
  const unit = await add('learning_units', { course_id: course.id, title: 'Unit', position: 1 });
  const lesson = await add('learning_lessons', {
    course_id: course.id,
    unit_id: unit.id,
    language_code: 'en',
    stable_key: 'grammar-lesson',
    revision: 1,
    title: 'Grammar lesson',
    skill: 'writing',
    purpose: 'lesson',
    position: 1,
    estimated_minutes: 5,
    import_id: imported.id,
    content: '{}',
  });
  ids.lesson = lesson.id;
  const exercise = await add('learning_exercises', {
    lesson_id: lesson.id,
    course_id: course.id,
    language_code: 'en',
    type: 'multiple_choice',
    skill: 'writing',
    difficulty: 'intermediate',
    prompt: 'I ___ finished.',
    options: JSON.stringify([
      { id: 'have', text: 'have' },
      { id: 'has', text: 'has' },
    ]),
    guidance: JSON.stringify({ vi: 'Chủ ngữ I đi với have', en: 'Use have with I' }),
    estimated_minutes: 1,
    position: 1,
    grammar_point_id: point.id,
  });
  ids.exercise = exercise.id;
  await add('learning_exercise_keys', {
    exercise_id: exercise.id,
    grading: JSON.stringify({ answer: 'have' }),
    explanation: 'I have finished.',
  });
  await db.query("UPDATE learning.learning_lessons SET status = 'published', published_at = now() WHERE id = $1", [
    lesson.id,
  ]);
  app = createApp({
    pool,
    config: parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 5000 }),
    verifyAccessToken: async (token) => tokens[token]?.() ?? null,
  });
});
after(async () => {
  await db?.close();
});

test('grammar points list by language and level, page by cursor and hide disabled languages', async () => {
  const all = (await call('get', '/grammar?languageCode=en').expect(200)).body.data;
  assert.equal(all.items.length, 2);
  all.items.forEach((point) => schema('GrammarPoint', point));
  const basic = (await call('get', '/grammar?languageCode=en&level=basic').expect(200)).body.data;
  assert.deepEqual(
    basic.items.map(({ id }) => id),
    [ids.basicPoint],
  );
  const first = (await call('get', '/grammar?languageCode=en&limit=1').expect(200)).body.data;
  assert.equal(first.items.length, 1);
  assert.ok(first.nextCursor);
  const second = (await call('get', `/grammar?languageCode=en&limit=1&cursor=${first.nextCursor}`).expect(200)).body
    .data;
  assert.equal(second.items.length, 1);
  assert.notEqual(second.items[0].id, first.items[0].id);
  assert.equal(second.nextCursor, null);

  const point = (await call('get', `/grammar/${ids.point}`).expect(200)).body.data;
  assert.equal(point.title, 'Present perfect');
  assert.equal(point.level, 'intermediate');
  await call('get', `/grammar/${randomUUID()}`).expect(404);
  assert.equal((await call('get', '/grammar?languageCode=zh').expect(403)).body.error.code, 'FORBIDDEN');
  await call('get', '/grammar?languageCode=fr').expect(422);
  await request(app).get('/api/v2/grammar?languageCode=en').expect(401);
});

test('grammar exercises follow enrollment and never leak the answer key', async () => {
  const exercises = (await call('get', `/grammar/${ids.point}/exercises`).expect(200)).body.data;
  assert.deepEqual(exercises, [
    {
      id: ids.exercise,
      lessonId: ids.lesson,
      type: 'multiple_choice',
      skill: 'writing',
      prompt: 'I ___ finished.',
      options: [
        { id: 'have', text: 'have' },
        { id: 'has', text: 'has' },
      ],
      guidance: 'Chủ ngữ I đi với have',
    },
  ]);
  assert.ok(!JSON.stringify(exercises).includes('I have finished.'));
  // Not enrolled: the exercise is simply not listed.
  assert.deepEqual((await call('get', `/grammar/${ids.point}/exercises`, 'outsider').expect(200)).body.data, []);
  // A course that turns grammar off hides its exercises.
  await db.query(`UPDATE learning.learning_courses SET feature_flags = '{"grammar": false}' WHERE id = $1`, [
    ids.course,
  ]);
  try {
    assert.deepEqual((await call('get', `/grammar/${ids.point}/exercises`).expect(200)).body.data, []);
  } finally {
    await db.query(`UPDATE learning.learning_courses SET feature_flags = '{}' WHERE id = $1`, [ids.course]);
  }
});

test('the latest wrong answer puts a grammar exercise on the retry list until it is answered correctly', async () => {
  assert.deepEqual((await call('get', '/grammar/incorrect-exercises?languageCode=en').expect(200)).body.data, {
    items: [],
    nextCursor: null,
  });
  const session = (
    await call('post', '/practice/sessions', 'learner', {
      lessonId: ids.lesson,
      contentVersion: 1,
      clientRequestId: 'grammar-session',
    }).expect(200)
  ).body.data;
  const wrong = (
    await call('post', `/exercises/${ids.exercise}/attempts`, 'learner', {
      sessionId: session.id,
      contentVersion: 1,
      value: 'has',
      clientRequestId: 'grammar-wrong',
    }).expect(200)
  ).body.data;
  assert.equal(wrong.correct, false);
  const retry = (await call('get', '/grammar/incorrect-exercises?languageCode=en').expect(200)).body.data;
  assert.deepEqual(
    retry.items.map(({ id }) => id),
    [ids.exercise],
  );
  // Other learners have their own list.
  assert.deepEqual(
    (await call('get', '/grammar/incorrect-exercises?languageCode=en', 'outsider').expect(200)).body.data.items,
    [],
  );

  await call('post', `/exercises/${ids.exercise}/attempts`, 'learner', {
    sessionId: session.id,
    contentVersion: 1,
    value: 'have',
    clientRequestId: 'grammar-right',
    retryOfAnswerId: wrong.answerId,
  }).expect(200);
  assert.deepEqual((await call('get', '/grammar/incorrect-exercises?languageCode=en').expect(200)).body.data.items, []);
});

test('available features merge the language capability with the course override', async () => {
  const features = (await call('get', `/features/courses/${ids.course}`).expect(200)).body.data;
  assert.equal(features.grammar, true);
  assert.equal(features.reading, true);
  assert.equal(features.games, false, 'unset in the language means off');
  await db.query(
    `UPDATE learning.learning_courses SET feature_flags = '{"reading": false, "games": true}' WHERE id = $1`,
    [ids.course],
  );
  try {
    const overridden = (await call('get', `/features/courses/${ids.course}`).expect(200)).body.data;
    assert.equal(overridden.reading, false, 'a course can turn a feature off');
    assert.equal(overridden.games, false, 'a course cannot turn on what the language does not offer');
  } finally {
    await db.query(`UPDATE learning.learning_courses SET feature_flags = '{}' WHERE id = $1`, [ids.course]);
  }
  await call('get', `/features/courses/${randomUUID()}`).expect(404);
});

test('only content admins change feature flags, and only known flags are stored', async () => {
  await call('patch', '/features/languages/en', 'learner', { games: true }).expect(403);
  await call('patch', `/features/courses/${ids.course}`, 'learner', { games: false }).expect(403);
  try {
    const language = (await call('patch', '/features/languages/en', 'admin', { games: true }).expect(200)).body.data;
    assert.equal(language.games, true);
    assert.equal(language.grammar, true, 'other flags are kept');
    await call('patch', '/features/languages/en', 'admin', { unknownFlag: true }).expect(422);
    await call('patch', '/features/languages/en', 'admin', {}).expect(422);

    const course = (await call('patch', `/features/courses/${ids.course}`, 'admin', { games: false }).expect(200)).body
      .data;
    assert.deepEqual(course, { games: false });
    assert.equal((await call('get', `/features/courses/${ids.course}`).expect(200)).body.data.games, false);
    await call('patch', `/features/courses/${randomUUID()}`, 'admin', { games: true }).expect(404);
  } finally {
    await setLanguage('en', EN_FEATURES);
    await db.query(`UPDATE learning.learning_courses SET feature_flags = '{}' WHERE id = $1`, [ids.course]);
  }
});
