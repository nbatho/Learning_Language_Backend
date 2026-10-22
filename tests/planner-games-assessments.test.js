import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { dataSchemas } from '../src/routes/contracts.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

let db, app, learner, other, course, assessment, assignment, item;
const call = (method, path, body, token = 'learner') => {
  const req = request(app)[method](`/api/v2${path}`).set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.send(body);
};
const add = async (table, values) =>
  (
    await db.query(
      `INSERT INTO learning.${table}
  (${Object.keys(values).join(',')}) VALUES (${Object.keys(values)
    .map((_, i) => `$${i + 1}`)
    .join(',')})
  RETURNING *`,
      Object.values(values),
    )
  ).rows[0];
const dateAfter = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const schema = (name, value) => assert.ok(z.fromJSONSchema(dataSchemas[name]).safeParse(value).success, name);

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  let pending = Promise.resolve();
  const pool = {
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
  learner = (await add('learning_users', { display_name: 'Learner' })).id;
  other = (await add('learning_users', { display_name: 'Other' })).id;
  const imported = await add('learning_content_imports', {
    manifest_key: 'hung-modules-tests',
    manifest_hash: 'a'.repeat(64),
    authored_by: learner,
    reviewed_by: other,
    reviewed_at: new Date(),
    status: 'approved',
    source_references: '[]',
  });
  await add('learning_languages', {
    code: 'en',
    name: 'English',
    capabilities: JSON.stringify({ features: { planner: true, games: true, assessment: true } }),
  });
  const curriculum = await add('learning_curriculum_versions', {
    language_code: 'en',
    framework_code: 'supplementary',
    edition: 'test',
    source_url: 'https://example.invalid/test',
    retrieved_on: '2026-10-22',
    source_hash: 'b'.repeat(64),
  });
  course = await add('learning_courses', {
    curriculum_id: curriculum.id,
    language_code: 'en',
    slug: 'hung-modules',
    title: 'Module tests',
    status: 'published',
    feature_flags: '{}',
  });
  await add('learning_enrollments', { user_id: learner, course_id: course.id });
  const unit = await add('learning_units', { course_id: course.id, title: 'Unit', position: 1 });
  async function lesson(purpose, position) {
    const row = await add('learning_lessons', {
      course_id: course.id,
      unit_id: unit.id,
      language_code: 'en',
      stable_key: randomUUID(),
      revision: 1,
      title: purpose,
      skill: 'reading',
      purpose,
      position,
      estimated_minutes: 5,
      import_id: imported.id,
      content: '{}',
    });
    const exercise = await add('learning_exercises', {
      lesson_id: row.id,
      course_id: course.id,
      language_code: 'en',
      type: 'multiple_choice',
      skill: 'reading',
      difficulty: 'basic',
      prompt: 'Choose an answer',
      options: JSON.stringify([
        { id: 'yes', text: 'Yes' },
        { id: 'no', text: 'No' },
      ]),
      guidance: '{}',
      estimated_minutes: 1,
      position: 1,
    });
    await add('learning_exercise_keys', {
      exercise_id: exercise.id,
      grading: JSON.stringify({ answer: 'yes' }),
      explanation: 'Private key',
    });
    return { ...row, exercise };
  }
  const teaching = await lesson('lesson', 1);
  const bank = await lesson('assessment_bank', 2);
  const topic = await add('learning_topics', {
    language_code: 'en',
    slug: 'test',
    title: 'Test topic',
    status: 'published',
    import_id: imported.id,
  });
  for (const [index, text] of ['hello', 'world'].entries()) {
    const word = await add('learning_lexemes', {
      language_code: 'en',
      stable_key: text,
      text,
      normalized_text: text,
      import_id: imported.id,
    });
    await add('learning_meanings', { lexeme_id: word.id, locale: 'en', sense_index: 1, gloss: `Meaning ${text}` });
    await add('learning_lesson_lexemes', {
      lesson_id: teaching.id,
      lexeme_id: word.id,
      language_code: 'en',
      position: index + 1,
    });
    await add('learning_topic_lexemes', {
      topic_id: topic.id,
      lexeme_id: word.id,
      language_code: 'en',
      position: index + 1,
    });
  }
  await db.query(
    "UPDATE learning.learning_lessons SET status='published',published_at=now() WHERE id=ANY($1::uuid[])",
    [[teaching.id, bank.id]],
  );
  assessment = await add('learning_assessments', {
    course_id: course.id,
    stable_key: 'test',
    revision: 1,
    kind: 'periodic',
    blueprint_key: 'test',
    blueprint_version: 1,
    blueprint: '{}',
    title: 'Reading check',
    duration_minutes: 5,
    import_id: imported.id,
  });
  const section = await add('learning_assessment_sections', {
    assessment_id: assessment.id,
    course_id: course.id,
    skill: 'reading',
    duration_minutes: 5,
    position: 1,
  });
  item = await add('learning_assessment_items', {
    assessment_id: assessment.id,
    course_id: course.id,
    section_id: section.id,
    exercise_id: bank.exercise.id,
    points: 1,
    position: 1,
  });
  await db.query("UPDATE learning.learning_assessments SET status='published',published_at=now() WHERE id=$1", [
    assessment.id,
  ]);
  assignment = await add('learning_assessment_assignments', {
    assessment_id: assessment.id,
    course_id: course.id,
    user_id: learner,
    occurrence_key: 'first',
    opens_at: new Date(Date.now() - 60000),
    due_at: new Date(Date.now() + 3600000),
  });
  app = createApp({
    pool,
    config: parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 5000 }),
    verifyAccessToken: async (token) => ({ id: token === 'learner' ? learner : other, roles: ['learner'] }),
  });
});
after(async () => {
  await db?.close();
});

test('planner keeps version checks, schedule transactions and validation details through HTTP', async () => {
  const base = `/planner/plans/${course.id}`;
  const invalid = await call('put', `${base}/goals`, { weeklyMinutes: 60 }).expect(422);
  assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');
  assert.equal(invalid.body.error.details[0].field, 'body.targetDate');
  let plan = (await call('put', `${base}/goals`, { weeklyMinutes: 60, targetDate: dateAfter(7) }).expect(200)).body
    .data;
  schema('StudyPlan', plan);
  assert.deepEqual((await call('get', base).expect(200)).body.data, plan);
  assert.equal((await call('put', `${base}/goals`, { weeklyMinutes: 70 }).expect(409)).body.error.code, 'CONFLICT');
  const availability = {
    timezone: 'Asia/Ho_Chi_Minh',
    expectedVersion: plan.version,
    windows: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, start: '09:00', end: '18:00' })),
  };
  const badZone = await call('put', `${base}/availability`, { ...availability, timezone: 'invalid' }).expect(422);
  assert.equal(badZone.body.error.details[0].field, 'body.timezone');
  plan = (await call('put', `${base}/availability`, availability).expect(200)).body.data;
  const generation = { from: dateAfter(2), to: dateAfter(2), expectedVersion: plan.version };
  const tasks = (await call('post', `${base}/tasks/generate`, generation).expect(200)).body.data;
  assert.equal(tasks.length, 1);
  schema('PlanTask', tasks[0]);
  const task = tasks[0];
  const move = {
    startsAt: new Date(Date.parse(task.startsAt) + 3600000).toISOString(),
    endsAt: new Date(Date.parse(task.endsAt) + 3600000).toISOString(),
    expectedVersion: task.scheduleVersion,
  };
  const moved = (await call('post', `/planner/tasks/${task.id}/reschedule`, move).expect(200)).body.data;
  assert.equal(moved.scheduleVersion, task.scheduleVersion + 1);
  await call('post', `/planner/tasks/${task.id}/reschedule`, move).expect(409);
  assert.equal((await call('post', `${base}/pause`).expect(200)).body.data.status, 'paused');
  assert.equal((await call('post', `${base}/resume`).expect(200)).body.data.status, 'active');
  await call('get', base, undefined, 'other').expect(403);
});

test('games preserve request replay, first answers, private keys and committed expiry', async () => {
  const body = { courseId: course.id, mode: 'quiz', clientRequestId: 'game-start' };
  const game = (await call('post', '/games/sessions', body).expect(200)).body.data;
  schema('GameSession', game);
  assert.equal(game.questions.length, 2);
  assert.ok(!JSON.stringify(game).includes('correctId'));
  assert.equal((await call('post', '/games/sessions', body).expect(200)).body.data.id, game.id);
  await call('get', `/games/sessions/${game.id}`, undefined, 'other').expect(404);
  const snapshot = (
    await db.query('SELECT question_snapshot FROM learning.learning_game_sessions WHERE id=$1', [game.id])
  ).rows[0].question_snapshot;
  const path = `/games/sessions/${game.id}/answers`;
  const answerBody = { questionId: snapshot[0].id, selectedId: snapshot[0].correctId, clientRequestId: 'first-answer' };
  const answer = (await call('post', path, answerBody).expect(200)).body.data;
  assert.equal(answer.score, 50);
  assert.deepEqual((await call('post', path, answerBody).expect(200)).body.data, answer);
  await call('post', path, { ...answerBody, selectedId: 'different' }).expect(409);
  await call('post', path, { ...answerBody, clientRequestId: 'duplicate' }).expect(409);
  const legacyId = 'answer-from-before-refactor';
  const legacyHash = createHash('sha256').update(legacyId).digest('hex').slice(0, 32);
  await add('learning_requests', {
    user_id: learner,
    scope: 'games.answer',
    client_request_id: legacyHash.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
    payload_hash: createHash('sha256')
      .update(
        JSON.stringify({ sessionId: game.id, questionId: answerBody.questionId, selectedId: answerBody.selectedId }),
      )
      .digest('hex'),
    response: JSON.stringify(answer),
  });
  assert.deepEqual(
    (await call('post', path, { ...answerBody, clientRequestId: legacyId }).expect(200)).body.data,
    answer,
  );
  assert.equal((await call('post', `/games/sessions/${game.id}/finish`).expect(200)).body.data.status, 'completed');
  await call('post', path, {
    questionId: snapshot[1].id,
    selectedId: snapshot[1].correctId,
    clientRequestId: 'closed',
  }).expect(409);
  const expiring = (await call('post', '/games/sessions', { ...body, clientRequestId: 'expires' }).expect(200)).body
    .data;
  await db.query(
    "UPDATE learning.learning_game_sessions SET started_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute' WHERE id=$1",
    [expiring.id],
  );
  await call('post', `/games/sessions/${expiring.id}/answers`, {
    questionId: expiring.questions[0].id,
    selectedId: expiring.questions[0].options[0].id,
    clientRequestId: 'too-late',
  }).expect(409);
  assert.equal(
    (await db.query('SELECT status FROM learning.learning_game_sessions WHERE id=$1', [expiring.id])).rows[0].status,
    'expired',
  );
});

test('assessments keep autosave versions, legacy receipts and objective submission atomic', async () => {
  const list = (await call('get', `/assessments?courseId=${course.id}`).expect(200)).body.data;
  assert.equal(list.items[0].id, assessment.id);
  const start = { clientRequestId: 'start-assessment' };
  const attemptsPath = `/assessments/assignments/${assignment.id}/attempts`;
  const attempt = (await call('post', attemptsPath, start).expect(200)).body.data;
  schema('AssessmentAttempt', attempt);
  assert.equal((await call('post', attemptsPath, start).expect(200)).body.data.id, attempt.id);
  const path = `/assessments/attempts/${attempt.id}`;
  const responsePath = `${path}/responses/${item.id}`;
  const save = { value: 'yes', expectedVersion: 0, clientRequestId: 'save-assessment' };
  const saved = (await call('put', responsePath, save).expect(200)).body.data;
  assert.deepEqual((await call('put', responsePath, save).expect(200)).body.data, saved);
  await call('put', responsePath, { ...save, value: 'no' }).expect(409);
  await call('put', responsePath, { ...save, clientRequestId: 'stale-save' }).expect(409);
  const legacyId = randomUUID();
  await add('learning_requests', {
    user_id: learner,
    scope: 'assessment.response.save',
    client_request_id: legacyId,
    payload_hash: createHash('sha256')
      .update(JSON.stringify({ attemptId: attempt.id, itemId: item.id, value: 'yes', expectedVersion: 0 }))
      .digest('hex'),
    response: JSON.stringify(saved),
  });
  assert.deepEqual(
    (await call('put', responsePath, { ...save, clientRequestId: legacyId.toUpperCase() }).expect(200)).body.data,
    saved,
  );
  const submit = { clientRequestId: 'submit-assessment' };
  const submitted = (await call('post', `${path}/submit`, submit).expect(200)).body.data;
  assert.equal(submitted.status, 'graded');
  assert.deepEqual((await call('post', `${path}/submit`, submit).expect(200)).body.data, submitted);
  assert.deepEqual(
    (await call('post', `${path}/submit`, { clientRequestId: 'new-submit-id' }).expect(200)).body.data,
    submitted,
  );
  const result = (await call('get', `${path}/result`).expect(200)).body.data;
  schema('AssessmentResult', result);
  assert.equal(Number(result.totalScore), 100);
  assert.equal(result.passed, true);
  await call('get', `${path}/result`, undefined, 'other').expect(404);
  assert.deepEqual((await call('put', responsePath, save).expect(200)).body.data, saved);
  const rows = (
    await db.query('SELECT count(*)::int AS count FROM learning.learning_activities WHERE source_id=$1', [attempt.id])
  ).rows;
  assert.equal(rows[0].count, 1);
});
