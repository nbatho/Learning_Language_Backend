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
import { runGamesExpiryOnce } from '../src/jobs/games-expiry.js';
import { runAssessmentExpiryOnce } from '../src/jobs/assessment-expiry.js';
import { runAssessmentPurgeOnce } from '../src/jobs/assessment-purge.js';
import { runMediaCleanupOnce } from '../src/jobs/media-cleanup.js';
import { scheduleRecurringAssessments } from '../src/modules/planner/planner.service.js';
import { MAX_ATTEMPTS, toResult } from '../src/modules/assessments/assessments.service.js';

let db, app, pool, learner, other, course, assessment, assignment, item, teaching;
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
    capabilities: JSON.stringify({ features: { planner: true, games: true, assessment: true, reading: true } }),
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
  teaching = await lesson('lesson', 1);
  const bank = await lesson('assessment_bank', 2);
  // The exam item reads a passage embedded in its bank lesson; the transcript must never reach the learner.
  const stimulusId = randomUUID();
  await db.query('UPDATE learning.learning_lessons SET content = $2 WHERE id = $1', [
    bank.id,
    JSON.stringify({ stimuli: [{ id: stimulusId, type: 'text', text: 'Read this passage.', transcript: 'secret' }] }),
  ]);
  await db.query('UPDATE learning.learning_exercises SET stimulus_id = $2 WHERE id = $1', [
    bank.exercise.id,
    stimulusId,
  ]);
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

test('planner rejects unsupported goal dates before creating a plan', async () => {
  for (const targetDate of ['0000-01-01', '0099-12-31', '1969-12-31', '2100-01-05', '9999-12-31', dateAfter(367)]) {
    const result = await call('put', `/planner/plans/${course.id}/goals`, { weeklyMinutes: 60, targetDate }).expect(
      422,
    );
    assert.equal(result.body.error.code, 'VALIDATION_ERROR');
    assert.equal(result.body.error.details[0].field, 'body.targetDate');
  }
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM learning.learning_study_plans WHERE user_id=$1', [learner])).rows[0]
      .n,
    0,
  );
});

test('planner keeps version checks, schedule transactions and validation details through HTTP', async () => {
  const base = `/planner/plans/${course.id}`;
  const invalid = await call('put', `${base}/goals`, { weeklyMinutes: 60 }).expect(422);
  assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');
  assert.equal(invalid.body.error.details[0].field, 'body.targetDate');
  let plan = (await call('put', `${base}/goals`, { weeklyMinutes: 60, targetDate: dateAfter(7), assessmentCycle: 'weekly' }).expect(200)).body
    .data;
  schema('StudyPlan', plan);
  assert.equal(plan.targetDate, dateAfter(7));
  assert.equal(plan.assessmentCycle, 'weekly');
  assert.deepEqual(plan.progress, {
    totalTasks: 0,
    completedTasks: 0,
    scheduledTasks: 0,
    missedTasks: 0,
    skippedTasks: 0,
    percent: 0,
  });
  assert.deepEqual((await call('get', base).expect(200)).body.data, plan);
  assert.equal((await call('put', `${base}/goals`, { weeklyMinutes: 70 }).expect(409)).body.error.code, 'CONFLICT');
  const changed = (await call('put', `${base}/goals`, {
    weeklyMinutes: 60, assessmentCycle: 'none', expectedVersion: plan.version,
  }).expect(200)).body.data;
  assert.equal(changed.assessmentCycle, 'none');
  assert.equal(changed.version, plan.version + 1);
  plan = changed;
  const availability = {
    timezone: 'Asia/Ho_Chi_Minh',
    expectedVersion: plan.version,
    windows: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, start: '09:00', end: '18:00' })),
  };
  const badZone = await call('put', `${base}/availability`, { ...availability, timezone: 'invalid' }).expect(422);
  assert.equal(badZone.body.error.details[0].field, 'body.timezone');
  plan = (await call('put', `${base}/availability`, availability).expect(200)).body.data;
  assert.equal(plan.targetDate, dateAfter(7));
  const generation = { from: dateAfter(2), to: dateAfter(2), expectedVersion: plan.version };
  const beforePreview = plan;
  const preview = (await call('post', `${base}/tasks/preview`, generation).expect(200)).body.data;
  assert.equal(preview.length, 1);
  schema('SuggestedPlanTask', preview[0]);
  assert.deepEqual((await call('get', base).expect(200)).body.data, beforePreview);
  await call('post', `${base}/tasks/preview`, { ...generation, expectedVersion: plan.version - 1 }).expect(409);
  const tasks = (await call('post', `${base}/tasks/generate`, generation).expect(200)).body.data;
  assert.deepEqual(preview, tasks.map(({ kind, title, startsAt, estimatedMinutes }) => ({ kind, title, startsAt, estimatedMinutes })));
  assert.equal(tasks.length, 1);
  schema('PlanTask', tasks[0]);
  assert.equal(tasks[0].kind, 'lesson');
  assert.equal(tasks[0].lessonId, teaching.id);
  assert.equal(tasks[0].estimatedMinutes, 5);
  const task = tasks[0];
  const move = {
    startsAt: new Date(Date.parse(task.startsAt) + 3600000).toISOString(),
    endsAt: new Date(Date.parse(task.endsAt) + 3600000).toISOString(),
    expectedVersion: task.scheduleVersion,
  };
  const moved = (await call('post', `/planner/tasks/${task.id}/reschedule`, move).expect(200)).body.data;
  assert.equal(moved.scheduleVersion, task.scheduleVersion + 1);
  schema('PlanTask', moved);
  assert.equal(moved.kind, task.kind);
  assert.equal(moved.lessonId, task.lessonId);
  assert.equal(moved.estimatedMinutes, task.estimatedMinutes);
  const listed = (
    await call('get', `/planner/tasks?courseId=${course.id}&from=${dateAfter(2)}&to=${dateAfter(2)}`).expect(200)
  ).body.data;
  assert.deepEqual(
    listed.find((entry) => entry.id === moved.id),
    moved,
  );
  await call('post', `/planner/tasks/${task.id}/reschedule`, move).expect(409);
  const paused = (await call('post', `${base}/pause`).expect(200)).body.data;
  assert.equal(paused.status, 'paused');
  assert.equal(paused.targetDate, plan.targetDate);
  const resumed = (await call('post', `${base}/resume`).expect(200)).body.data;
  assert.equal(resumed.status, 'active');
  assert.equal(resumed.targetDate, plan.targetDate);
  await call('get', base, undefined, 'other').expect(403);
});

test('planner validates extreme dates, the rolling horizon and legacy invalid targets without writing tasks', async () => {
  const base = `/planner/plans/${course.id}`;
  const validation = (result, field) => {
    assert.equal(result.body.error.code, 'VALIDATION_ERROR');
    assert.equal(result.body.error.details[0].field, field);
  };
  const before = (
    await db.query('SELECT count(*)::int AS n FROM learning.learning_plan_tasks WHERE user_id=$1', [learner])
  ).rows[0].n;
  let plan = (await call('get', base).expect(200)).body.data;
  for (const [from, to, field] of [
    ['9999-12-31', '9999-12-31', 'from'],
    ['9999-12-27', '9999-12-30', 'from'],
    ['0099-12-31', '0100-01-01', 'from'],
    ['1969-12-31', '1970-01-01', 'from'],
    [dateAfter(1), '9999-12-31', 'to'],
    ['2100-01-04', '2100-01-05', 'from'],
  ]) {
    validation(
      await call('get', `/planner/tasks?courseId=${course.id}&from=${from}&to=${to}`).expect(422),
      `query.${field}`,
    );
    validation(
      await call('post', `${base}/tasks/generate`, { from, to, expectedVersion: plan.version }).expect(422),
      `body.${field}`,
    );
  }
  for (const date of ['1970-01-01', '2099-12-31']) {
    await call('get', `/planner/tasks?courseId=${course.id}&from=${date}&to=${date}`).expect(200);
  }
  const {
    rows: [boundary],
  } = await db.query(
    `SELECT
    to_char((now() AT TIME ZONE $1)::date + 365, 'YYYY-MM-DD') AS allowed,
    to_char((now() AT TIME ZONE $1)::date + 366, 'YYYY-MM-DD') AS rejected`,
    [plan.timezone],
  );
  const originalTarget = (
    await db.query('SELECT target_date::text AS target FROM learning.learning_study_plans WHERE id=$1', [plan.id])
  ).rows[0].target;
  validation(
    await call('put', `${base}/goals`, {
      weeklyMinutes: 60,
      targetDate: boundary.rejected,
      expectedVersion: plan.version,
    }).expect(422),
    'body.targetDate',
  );
  assert.equal((await call('get', base).expect(200)).body.data.version, plan.version);
  plan = (
    await call('put', `${base}/goals`, {
      weeklyMinutes: 60,
      targetDate: boundary.allowed,
      expectedVersion: plan.version,
    }).expect(200)
  ).body.data;
  assert.equal(plan.targetDate, boundary.allowed);
  assert.equal((await call('get', base).expect(200)).body.data.targetDate, boundary.allowed);
  await call('post', `${base}/tasks/generate`, {
    from: boundary.allowed,
    to: boundary.allowed,
    expectedVersion: plan.version,
  }).expect(200);
  validation(
    await call('post', `${base}/tasks/generate`, {
      from: boundary.rejected,
      to: boundary.rejected,
      expectedVersion: plan.version,
    }).expect(422),
    'body.from',
  );
  validation(
    await call('post', `${base}/tasks/generate`, {
      from: boundary.allowed,
      to: boundary.rejected,
      expectedVersion: plan.version,
    }).expect(422),
    'body.to',
  );
  const task = (
    await db.query(
      `SELECT id, schedule_version FROM learning.learning_plan_tasks WHERE user_id=$1 AND status='scheduled' LIMIT 1`,
      [learner],
    )
  ).rows[0];
  for (const day of [boundary.rejected, '2100-01-05', '9999-12-31']) {
    validation(
      await call('post', `/planner/tasks/${task.id}/reschedule`, {
        startsAt: `${day}T09:00:00+07:00`,
        endsAt: `${day}T09:05:00+07:00`,
        expectedVersion: task.schedule_version,
      }).expect(422),
      'body.startsAt',
    );
  }
  validation(
    await call('post', `/planner/tasks/${task.id}/reschedule`, {
      startsAt: `${boundary.allowed}T23:56:00+07:00`,
      endsAt: `${boundary.rejected}T00:01:00+07:00`,
      expectedVersion: task.schedule_version,
    }).expect(422),
    'body.endsAt',
  );
  await call('post', `/planner/tasks/${task.id}/reschedule`, {
    startsAt: `${boundary.allowed}T09:00:00+07:00`,
    endsAt: `${boundary.allowed}T09:05:00+07:00`,
    expectedVersion: task.schedule_version,
  }).expect(200);
  // Existing invalid rows must not bypass validation through generation/resume or a no-op update.
  await db.query(`UPDATE learning.learning_study_plans SET target_date='9999-12-31' WHERE id=$1`, [plan.id]);
  validation(
    await call('post', `${base}/tasks/generate`, {
      from: dateAfter(1),
      to: dateAfter(1),
      expectedVersion: plan.version,
    }).expect(422),
    'targetDate',
  );
  validation(
    await call('put', `${base}/goals`, {
      weeklyMinutes: 60,
      targetDate: '9999-12-31',
      expectedVersion: plan.version,
    }).expect(422),
    'body.targetDate',
  );
  plan = (await call('post', `${base}/pause`).expect(200)).body.data;
  validation(await call('post', `${base}/resume`).expect(422), 'targetDate');
  plan = (
    await call('put', `${base}/goals`, {
      weeklyMinutes: 60,
      targetDate: originalTarget,
      expectedVersion: plan.version,
    }).expect(200)
  ).body.data;
  await call('post', `${base}/resume`).expect(200);
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM learning.learning_plan_tasks WHERE user_id=$1', [learner])).rows[0]
      .n,
    before,
  );
});

test('planner expires tasks, frees the weekly budget, replans missed lessons and credits completion once', async () => {
  const base = `/planner/plans/${course.id}`;
  const range = `/planner/tasks?courseId=${course.id}&from=${dateAfter(-1)}&to=${dateAfter(3)}`;
  const original = (
    await db.query(`SELECT * FROM learning.learning_plan_tasks WHERE user_id=$1 AND kind='lesson'`, [learner])
  ).rows[0];
  await db.query(
    `UPDATE learning.learning_plan_tasks SET scheduled_at=now()-interval '10 minutes',
    due_at=now()-interval '5 minutes' WHERE id=$1`,
    [original.id],
  );
  await call('get', range, undefined, 'other').expect(403);
  assert.equal(
    (await db.query('SELECT status FROM learning.learning_plan_tasks WHERE id=$1', [original.id])).rows[0].status,
    'scheduled',
  );
  const missed = (await call('get', range).expect(200)).body.data.find((t) => t.id === original.id);
  assert.equal(missed.status, 'missed');
  assert.equal(missed.scheduleVersion, original.schedule_version + 1);
  const reminders = (
    await db.query(`SELECT status FROM learning.learning_notification_events WHERE task_id=$1`, [original.id])
  ).rows;
  assert.ok(reminders.length);
  assert.ok(reminders.every((e) => e.status === 'cancelled'));
  assert.deepEqual(
    (await call('get', range).expect(200)).body.data.find((t) => t.id === original.id),
    missed,
  );
  let plan = (await call('get', base).expect(200)).body.data;
  assert.equal(plan.progress.missedTasks, 1);
  assert.equal(plan.progress.percent, 0);
  plan = (await call('put', `${base}/goals`, { weeklyMinutes: 5, expectedVersion: plan.version }).expect(200)).body
    .data;
  const replacement = (
    await call('post', `${base}/tasks/generate`, {
      from: dateAfter(2),
      to: dateAfter(2),
      expectedVersion: plan.version,
    }).expect(200)
  ).body.data;
  assert.equal(replacement.length, 1, 'missed lesson no longer occupies the entire five-minute weekly budget');
  assert.notEqual(replacement[0].id, missed.id);
  await call('post', `/exercises/lessons/${teaching.id}/attempts`, {
    contentVersion: 1,
    clientRequestId: randomUUID(),
    answers: [{ exerciseId: teaching.exercise.id, value: 'yes' }],
  }).expect(200);
  const tasks = (await call('get', range).expect(200)).body.data;
  assert.equal(tasks.find((t) => t.id === original.id).status, 'missed', 'old missed occurrence remains history');
  assert.equal(tasks.find((t) => t.id === replacement[0].id).status, 'completed');
  const completed = (await db.query('SELECT * FROM learning.learning_plan_tasks WHERE id=$1', [replacement[0].id]))
    .rows[0];
  assert.ok(completed.completed_at);
  const progress = (await call('get', base).expect(200)).body.data.progress;
  assert.deepEqual(progress, {
    totalTasks: 2,
    completedTasks: 1,
    scheduledTasks: 0,
    missedTasks: 1,
    skippedTasks: 0,
    percent: 50,
  });
  assert.deepEqual((await call('get', base).expect(200)).body.data.progress, progress);
  assert.equal(
    (
      await db.query(
        `SELECT count(*)::int AS n FROM learning.learning_notification_events WHERE task_id=$1 AND status='pending'`,
        [completed.id],
      )
    ).rows[0].n,
    0,
  );
});

test('planner review completion needs course reviews and all due cards, not just an empty queue', async () => {
  await db.query(
    `UPDATE learning.learning_languages SET capabilities=jsonb_set(capabilities, '{features,srs}', 'true') WHERE code='en'`,
  );
  const plan = (await call('get', `/planner/plans/${course.id}`).expect(200)).body.data;
  const review = await add('learning_plan_tasks', {
    user_id: learner,
    course_id: course.id,
    plan_id: plan.id,
    kind: 'review',
    scheduled_at: new Date(Date.now() - 60000),
    due_at: new Date(Date.now() + 29 * 60000),
    estimated_minutes: 30,
  });
  const range = `/planner/tasks?courseId=${course.id}&from=${dateAfter(-1)}&to=${dateAfter(1)}`;
  const status = async () => (await call('get', range).expect(200)).body.data.find((t) => t.id === review.id).status;
  const reviewDto = (await call('get', range).expect(200)).body.data.find((t) => t.id === review.id);
  schema('PlanTask', reviewDto);
  assert.equal(reviewDto.kind, 'review');
  assert.equal(reviewDto.lessonId, null);
  assert.equal(reviewDto.estimatedMinutes, 30);
  assert.equal(await status(), 'scheduled', 'empty queue without review evidence is not completion');
  const words = (
    await db.query('SELECT lexeme_id FROM learning.learning_lesson_lexemes WHERE lesson_id=$1', [teaching.id])
  ).rows;
  const cards = [];
  for (const word of words)
    cards.push(
      await add('learning_review_cards', { user_id: learner, lexeme_id: word.lexeme_id, language_code: 'en' }),
    );
  const submit = (card) =>
    call('post', '/reviews', {
      cardId: card.id,
      rating: 5,
      expectedVersion: card.version,
      courseId: course.id,
      clientRequestId: randomUUID(),
    }).expect(200);
  await submit(cards[0]);
  assert.equal(await status(), 'scheduled', 'one remaining due card prevents completion');
  await submit(cards[1]);
  assert.equal(await status(), 'completed');
  const version = (await db.query('SELECT version FROM learning.learning_plan_tasks WHERE id=$1', [review.id])).rows[0]
    .version;
  assert.equal(await status(), 'completed');
  assert.equal(
    (await db.query('SELECT version FROM learning.learning_plan_tasks WHERE id=$1', [review.id])).rows[0].version,
    version,
  );
  // A later review must not retroactively complete an older window with unfinished cards.
  const expired = await add('learning_plan_tasks', {
    user_id: learner,
    course_id: course.id,
    plan_id: plan.id,
    kind: 'review',
    scheduled_at: new Date(Date.now() - 10 * 60000),
    due_at: new Date(Date.now() - 5 * 60000),
    estimated_minutes: 5,
  });
  await db.query(
    `UPDATE learning.learning_review_cards SET created_at=now()-interval '1 day' WHERE id=ANY($1::uuid[])`,
    [cards.map((c) => c.id)],
  );
  await db.query(`UPDATE learning.learning_review_events SET reviewed_at=now()-interval '6 minutes' WHERE card_id=$1`, [
    cards[0].id,
  ]);
  await db.query(`UPDATE learning.learning_review_events SET reviewed_at=now()-interval '4 minutes' WHERE card_id=$1`, [
    cards[1].id,
  ]);
  assert.equal((await call('get', range).expect(200)).body.data.find((t) => t.id === expired.id).status, 'missed');
});

test('planner expires tasks elapsed while paused and never revives their reminders on resume', async () => {
  const base = `/planner/plans/${course.id}`;
  const plan = (await call('get', base).expect(200)).body.data;
  const task = await add('learning_plan_tasks', {
    user_id: learner,
    course_id: course.id,
    plan_id: plan.id,
    kind: 'review',
    scheduled_at: new Date(Date.now() + 86400000),
    due_at: new Date(Date.now() + 87000000),
    estimated_minutes: 5,
  });
  await call('post', `${base}/pause`).expect(200);
  await db.query(
    `UPDATE learning.learning_plan_tasks SET scheduled_at=now()-interval '10 minutes',
    due_at=now()-interval '5 minutes' WHERE id=$1`,
    [task.id],
  );
  const resumed = (await call('post', `${base}/resume`).expect(200)).body.data;
  assert.equal(resumed.status, 'active');
  assert.equal(
    (await db.query('SELECT status FROM learning.learning_plan_tasks WHERE id=$1', [task.id])).rows[0].status,
    'missed',
  );
  assert.equal(
    (
      await db.query(
        `SELECT count(*)::int AS n FROM learning.learning_notification_events WHERE task_id=$1 AND status='pending'`,
        [task.id],
      )
    ).rows[0].n,
    0,
  );
  schema('StudyPlan', resumed);
});

test('planner supports task skip/cancel, guarded completion, replacement plans and empty draft deletion', async () => {
  const base = `/planner/plans/${course.id}`;
  let plan = (await call('get', base).expect(200)).body.data;
  const command = { planId: plan.id, expectedVersion: plan.version };
  await call('post', `${base}/complete`, command).expect(409);
  await call('delete', base, command).expect(409);
  await call('post', `${base}/cancel`, { ...command, expectedVersion: plan.version + 1 }).expect(409);
  const addTask = () =>
    add('learning_plan_tasks', {
      user_id: learner,
      course_id: course.id,
      plan_id: plan.id,
      kind: 'review',
      scheduled_at: new Date(Date.now() + 86400000),
      due_at: new Date(Date.now() + 87000000),
      estimated_minutes: 5,
    });
  for (const action of ['skip', 'cancel']) {
    const task = await addTask();
    const event = await add('learning_notification_events', {
      user_id: learner,
      task_id: task.id,
      type: 'study_reminder',
      schedule_version: task.schedule_version,
      event_key: `${learner}/${task.id}/study_reminder/${task.schedule_version}`,
      scheduled_at: new Date(Date.now() + 3600000),
      expires_at: task.due_at,
      next_attempt_at: new Date(Date.now() + 3600000),
    });
    const path = `/planner/tasks/${task.id}/${action}`;
    const body = { expectedVersion: task.schedule_version };
    await call('post', path, body, 'other').expect(404);
    await call('post', path, { expectedVersion: 999 }).expect(409);
    const changed = (await call('post', path, body).expect(200)).body.data;
    schema('PlanTask', changed);
    assert.equal(changed.status, action === 'skip' ? 'skipped' : 'cancelled');
    assert.equal(changed.scheduleVersion, task.schedule_version + 1);
    assert.deepEqual((await call('post', path, body).expect(200)).body.data, changed);
    assert.equal(
      (await db.query('SELECT status FROM learning.learning_notification_events WHERE id=$1', [event.id])).rows[0]
        .status,
      'cancelled',
    );
  }
  // Resolve old missed occurrences explicitly; completing a plan never forges lesson results.
  const unresolved = (
    await db.query(
      `SELECT id, schedule_version FROM learning.learning_plan_tasks
    WHERE plan_id=$1 AND status IN ('scheduled','missed')`,
      [plan.id],
    )
  ).rows;
  for (const task of unresolved)
    await call('post', `/planner/tasks/${task.id}/skip`, { expectedVersion: task.schedule_version }).expect(200);
  const completed = (await call('post', `${base}/complete`, command).expect(200)).body.data;
  assert.equal(completed.status, 'completed');
  assert.equal(completed.progress.scheduledTasks, 0);
  assert.equal(completed.progress.missedTasks, 0);
  assert.deepEqual((await call('post', `${base}/complete`, command).expect(200)).body.data, completed);
  await call('post', `${base}/resume`).expect(409);
  await call('post', `${base}/cancel`, { planId: completed.id, expectedVersion: completed.version }).expect(409);
  plan = (await call('put', `${base}/goals`, { weeklyMinutes: 60, targetDate: dateAfter(7) }).expect(200)).body.data;
  assert.notEqual(plan.id, completed.id);
  assert.equal(plan.status, 'draft');
  await call('post', `${base}/cancel`, command).expect(409);
  await call('delete', base, { planId: plan.id, expectedVersion: plan.version + 1 }).expect(409);
  assert.deepEqual(
    (await call('delete', base, { planId: plan.id, expectedVersion: plan.version }).expect(200)).body.data,
    { success: true },
  );
  assert.equal(
    (await db.query('SELECT count(*)::int AS n FROM learning.learning_study_plans WHERE id=$1', [plan.id])).rows[0].n,
    0,
  );
  assert.equal(
    (await call('get', base).expect(200)).body.data.id,
    completed.id,
    'deleting a draft preserves prior history',
  );
});

test('cancelling a plan releases all scheduled tasks, cancels reminders and is safe across concurrent retries', async () => {
  const base = `/planner/plans/${course.id}`;
  let plan = (await call('put', `${base}/goals`, { weeklyMinutes: 60, targetDate: dateAfter(7) }).expect(200)).body
    .data;
  await db.query(`UPDATE learning.learning_study_plans SET status='active', confirmed_at=now() WHERE id=$1`, [plan.id]);
  const task = await add('learning_plan_tasks', {
    plan_id: plan.id,
    user_id: learner,
    course_id: course.id,
    kind: 'review',
    scheduled_at: new Date(Date.now() - 60000),
    due_at: new Date(Date.now() + 600000),
    estimated_minutes: 5,
  });
  const event = await add('learning_notification_events', {
    user_id: learner,
    task_id: task.id,
    type: 'study_reminder',
    schedule_version: 1,
    event_key: `${learner}/${task.id}/study_reminder/1`,
    scheduled_at: new Date(Date.now() - 900000),
    expires_at: task.due_at,
    next_attempt_at: new Date(),
  });
  const command = { planId: plan.id, expectedVersion: plan.version };
  await call('post', `${base}/cancel`, command, 'other').expect(403);
  const [first, retry] = await Promise.all([
    call('post', `${base}/cancel`, command).expect(200),
    call('post', `${base}/cancel`, command).expect(200),
  ]);
  assert.deepEqual(first.body.data, retry.body.data);
  assert.equal(first.body.data.status, 'cancelled');
  assert.equal(first.body.data.version, plan.version + 1);
  const cancelledTask = (
    await db.query('SELECT status, schedule_version FROM learning.learning_plan_tasks WHERE id=$1', [task.id])
  ).rows[0];
  assert.deepEqual(cancelledTask, { status: 'cancelled', schedule_version: 2 });
  assert.equal(
    (await db.query('SELECT status FROM learning.learning_notification_events WHERE id=$1', [event.id])).rows[0].status,
    'cancelled',
  );
  await call('post', `/planner/tasks/${task.id}/skip`, { expectedVersion: 2 }).expect(409);
  const replacement = (await call('put', `${base}/goals`, { weeklyMinutes: 60, targetDate: dateAfter(7) }).expect(200))
    .body.data;
  assert.equal(replacement.version, command.expectedVersion, 'replacement versions may match the old command');
  await call('post', `${base}/cancel`, command).expect(409);
  assert.equal((await call('get', base).expect(200)).body.data.status, 'draft');
  const draftCommand = { planId: replacement.id, expectedVersion: replacement.version };
  assert.equal((await call('post', `${base}/cancel`, draftCommand).expect(200)).body.data.status, 'cancelled');
});

// A second learner ('other') with two fresh courses, each holding two published 10-minute lessons.
async function plannerCourse(slug) {
  const {
    rows: [source],
  } = await db.query(
    `SELECT c.curriculum_id, l.import_id FROM learning.learning_courses c
    JOIN learning.learning_lessons l ON l.course_id = c.id WHERE c.id = $1 LIMIT 1`,
    [course.id],
  );
  const created = await add('learning_courses', {
    curriculum_id: source.curriculum_id,
    language_code: 'en',
    slug,
    title: slug,
    status: 'published',
    feature_flags: '{}',
  });
  const unit = await add('learning_units', { course_id: created.id, title: 'Unit', position: 1 });
  for (const position of [1, 2]) {
    const lesson = await add('learning_lessons', {
      course_id: created.id,
      unit_id: unit.id,
      language_code: 'en',
      stable_key: randomUUID(),
      revision: 1,
      title: `${slug} ${position}`,
      skill: 'reading',
      purpose: 'lesson',
      position,
      estimated_minutes: 10,
      import_id: source.import_id,
      content: '{}',
    });
    const exercise = await add('learning_exercises', {
      lesson_id: lesson.id,
      course_id: created.id,
      language_code: 'en',
      type: 'multiple_choice',
      skill: 'reading',
      difficulty: 'basic',
      prompt: 'Choose',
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
      explanation: 'Key',
    });
    await db.query("UPDATE learning.learning_lessons SET status='published', published_at=now() WHERE id=$1", [
      lesson.id,
    ]);
  }
  await add('learning_enrollments', { user_id: other, course_id: created.id });
  const base = `/planner/plans/${created.id}`;
  const plan = (
    await call('put', `${base}/goals`, { weeklyMinutes: 300, targetDate: dateAfter(10) }, 'other').expect(200)
  ).body.data;
  await call(
    'put',
    `${base}/availability`,
    {
      timezone: 'Asia/Ho_Chi_Minh',
      expectedVersion: plan.version,
      windows: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, start: '08:00', end: '20:00' })),
    },
    'other',
  ).expect(200);
  return { id: created.id, base };
}

test('planner frees paused slots, cancels displaced tasks on resume, bounds moves by duration and target date', async () => {
  const [a, b] = [await plannerCourse('planner-a'), await plannerCourse('planner-b')];
  const as = (method, path, body) => call(method, path, body, 'other');
  const plan = async ({ base }) => (await as('get', base).expect(200)).body.data;
  const generate = async (target, day) =>
    (
      await as('post', `${target.base}/tasks/generate`, {
        from: day,
        to: day,
        expectedVersion: (await plan(target)).version,
      }).expect(200)
    ).body.data;
  const status = async (id) =>
    (await db.query('SELECT status FROM learning.learning_plan_tasks WHERE id=$1', [id])).rows[0].status;
  const [day2, day3] = [dateAfter(2), dateAfter(3)];

  // PLN-10: request validation and response schemas follow the contract enums/patterns.
  const badWindow = await as('put', `${a.base}/availability`, {
    timezone: 'Asia/Ho_Chi_Minh',
    expectedVersion: (await plan(a)).version,
    windows: [{ weekday: 1, start: '9:00', end: '10:00' }],
  }).expect(422);
  assert.equal(badWindow.body.error.details[0].field, 'body.windows.0.start');

  // PLN-08: while A is paused its tasks hold no slot, so B is planned into the same time.
  const aFirst = await generate(a, day2);
  assert.equal(aFirst.length, 2);
  await as('post', `${a.base}/pause`).expect(200);
  const bTasks = await generate(b, day2);
  assert.deepEqual(
    bTasks.map(({ startsAt }) => startsAt),
    aFirst.map(({ startsAt }) => startsAt),
  );
  const resumed = (await as('post', `${a.base}/resume`).expect(200)).body.data;
  schema('StudyPlan', resumed);
  assert.equal(resumed.progress.totalTasks, 0, 'both displaced tasks of A are cancelled');
  for (const task of aFirst) assert.equal(await status(task.id), 'cancelled');
  const aAgain = await generate(a, day3);
  assert.deepEqual(
    aAgain.map(({ lessonId }) => lessonId),
    aFirst.map(({ lessonId }) => lessonId),
    'cancelled lessons are planned again',
  );

  // Rescheduling into a paused plan's slot is allowed; that task is cancelled when B resumes.
  await as('post', `${b.base}/pause`).expect(200);
  const [moving, other10] = aAgain;
  const moved = (
    await as('post', `/planner/tasks/${moving.id}/reschedule`, {
      startsAt: bTasks[0].startsAt,
      endsAt: bTasks[0].endsAt,
      expectedVersion: moving.scheduleVersion,
    }).expect(200)
  ).body.data;
  schema('PlanTask', moved);
  await as('post', `${b.base}/resume`).expect(200);
  assert.deepEqual([await status(bTasks[0].id), await status(bTasks[1].id)], ['cancelled', 'scheduled']);

  // PLN-07: a 10-minute task may take at most one 5-minute grid step more than its length.
  const move = (task, start, end) =>
    as('post', `/planner/tasks/${task.id}/reschedule`, {
      startsAt: `${start}+07:00`,
      endsAt: `${end}+07:00`,
      expectedVersion: task.scheduleVersion,
    });
  const tooLong = await move(other10, `${day3}T12:00:00`, `${day3}T12:30:00`).expect(422);
  assert.equal(tooLong.body.error.details[0].field, 'body.endsAt');
  await move(other10, `${day3}T12:00:00`, `${day3}T12:16:00`).expect(422);
  const longest = (await move(other10, `${day3}T12:00:00`, `${day3}T12:15:00`).expect(200)).body.data;

  // PLN-09: a task cannot move past the target date; changing the goal keeps placed tasks as they are.
  const late = await move(longest, `${dateAfter(12)}T09:00:00`, `${dateAfter(12)}T09:10:00`).expect(422);
  assert.deepEqual(late.body.error.details[0], {
    field: 'body.startsAt',
    message: 'Must not be after the plan target date',
  });
  const goal = (
    await as('put', `${a.base}/goals`, { weeklyMinutes: 10, expectedVersion: (await plan(a)).version }).expect(200)
  ).body.data;
  assert.equal(goal.progress.scheduledTasks, 2);
  assert.equal(await status(longest.id), 'scheduled');
});

test('migration 014 indexes the planner calendar, weekly budget and current plan lookups', async () => {
  const { rows } = await db.query(
    `SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'learning' AND indexname = ANY($1::text[]) ORDER BY indexname`,
    [['learning_plans_by_course', 'learning_tasks_by_course', 'learning_tasks_by_plan_start']],
  );
  assert.deepEqual(
    rows.map(({ indexname, indexdef }) => [indexname, indexdef.replace(/^.* USING btree /, '')]),
    [
      ['learning_plans_by_course', '(user_id, course_id)'],
      ['learning_tasks_by_course', '(user_id, course_id, scheduled_at)'],
      ['learning_tasks_by_plan_start', '(plan_id, scheduled_at)'],
    ],
  );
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

test('games show answers, reveal keys only after the game, record one activity and stay readable when disabled', async () => {
  const body = { courseId: course.id, mode: 'quiz', clientRequestId: 'game-review' };
  const game = (await call('post', '/games/sessions', body).expect(200)).body.data;
  assert.ok(game.questions.every((question) => question.answer === null && !('correctId' in question)));
  // PostgreSQL returns lower-case UUIDs; an upper-case course ID still replays the same game.
  const replay = (await call('post', '/games/sessions', { ...body, courseId: course.id.toUpperCase() }).expect(200))
    .body.data;
  assert.equal(replay.id, game.id);
  const [first, second] = (
    await db.query('SELECT question_snapshot FROM learning.learning_game_sessions WHERE id=$1', [game.id])
  ).rows[0].question_snapshot;
  const wrong = first.options.find((option) => option.id !== first.correctId).id;
  const path = `/games/sessions/${game.id}`;
  await call('post', `${path}/answers`, {
    questionId: first.id,
    selectedId: wrong,
    clientRequestId: 'review-1',
  }).expect(200);
  const playing = (await call('get', path).expect(200)).body.data;
  schema('GameSession', playing);
  assert.deepEqual(
    playing.questions.map((question) => question.answer),
    [{ selectedId: wrong, correct: false }, null],
  );
  assert.ok(!JSON.stringify(playing).includes('correctId'));
  const answer = { questionId: second.id, selectedId: second.correctId, clientRequestId: 'review-2' };
  await call('post', `${path}/answers`, answer).expect(200);
  const done = (await call('post', `${path}/finish`).expect(200)).body.data;
  schema('GameSession', done);
  assert.deepEqual([done.status, done.score], ['completed', 50]);
  assert.deepEqual(
    done.questions.map(({ correctId, answer: given }) => [correctId, given?.correct]),
    [
      [first.correctId, false],
      [second.correctId, true],
    ],
  );
  const activity = async (id) =>
    (await db.query("SELECT metadata FROM learning.learning_activities WHERE kind='game' AND source_id=$1", [id])).rows;
  assert.deepEqual(await activity(game.id), [
    { metadata: { mode: 'quiz', status: 'completed', score: 50, correctCount: 1, questionCount: 2 } },
  ]);
  const [{ feature_flags: flags }] = (
    await db.query('SELECT feature_flags FROM learning.learning_courses WHERE id=$1', [course.id])
  ).rows;
  await db.query(`UPDATE learning.learning_courses SET feature_flags='{"games":false}' WHERE id=$1`, [course.id]);
  try {
    assert.equal((await call('get', path).expect(200)).body.data.status, 'completed');
    await call('post', '/games/sessions', { ...body, clientRequestId: 'disabled' }).expect(403);
  } finally {
    await db.query('UPDATE learning.learning_courses SET feature_flags=$2 WHERE id=$1', [course.id, flags]);
  }
});

test('abandoned games expire at their deadline through the job or the next start, recorded once', async () => {
  const start = async (clientRequestId) =>
    (await call('post', '/games/sessions', { courseId: course.id, mode: 'matching', clientRequestId }).expect(200)).body
      .data;
  const overdue = (id) =>
    db.query(
      "UPDATE learning.learning_game_sessions SET started_at=now()-interval '2 minutes', expires_at=now()-interval '1 minute' WHERE id=$1",
      [id],
    );
  const state = async (id) =>
    (
      await db.query(
        `SELECT s.status, s.score, s.finished_at = s.expires_at AS "atDeadline",
          (SELECT count(*)::int FROM learning.learning_activities a WHERE a.kind='game' AND a.source_id=s.id) AS activities
        FROM learning.learning_game_sessions s WHERE s.id=$1`,
        [id],
      )
    ).rows[0];
  const abandoned = await start('abandoned');
  await overdue(abandoned.id);
  assert.equal(await runGamesExpiryOnce({ pool, batchSize: 1 }), 1);
  assert.deepEqual(await state(abandoned.id), { status: 'expired', score: 0, atDeadline: true, activities: 1 });
  assert.equal(await runGamesExpiryOnce({ pool }), 0);
  assert.equal((await call('get', `/games/sessions/${abandoned.id}`).expect(200)).body.data.status, 'expired');
  const left = await start('left-behind');
  await overdue(left.id);
  await start('next-game');
  assert.deepEqual(await state(left.id), { status: 'expired', score: 0, atDeadline: true, activities: 1 });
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
  const contentPath = `${path}/content`;
  const content = (await call('get', contentPath).expect(200)).body.data;
  schema('AssessmentContent', content);
  assert.equal(content.attemptId, attempt.id);
  assert.equal(content.assessmentId, assessment.id);
  assert.equal(content.listeningMaxPlays, 2);
  assert.equal(content.sections.length, 1);
  assert.equal(content.sections[0].skill, 'reading');
  assert.deepEqual(content.sections[0].items, [
    {
      id: item.id,
      type: 'multiple_choice',
      skill: 'reading',
      points: 1,
      answerable: true,
      prompt: 'Choose an answer',
      options: [
        { id: 'yes', text: 'Yes' },
        { id: 'no', text: 'No' },
      ],
      stimulus: { type: 'text', text: 'Read this passage.' },
      response: null,
    },
  ]);
  assert.ok(!/Private key|secret|grading/.test(JSON.stringify(content)));
  await call('get', contentPath, undefined, 'other').expect(404);
  const responsePath = `${path}/responses/${item.id}`;
  const save = { value: 'yes', expectedVersion: 0, clientRequestId: 'save-assessment' };
  const saved = (await call('put', responsePath, save).expect(200)).body.data;
  assert.deepEqual((await call('get', contentPath).expect(200)).body.data.sections[0].items[0].response, {
    value: 'yes',
    version: saved.version,
  });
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
  await call('get', contentPath).expect(409);
  assert.deepEqual((await call('post', `${path}/submit`, submit).expect(200)).body.data, submitted);
  assert.deepEqual(
    (await call('post', `${path}/submit`, { clientRequestId: 'new-submit-id' }).expect(200)).body.data,
    submitted,
  );
  const result = (await call('get', `${path}/result`).expect(200)).body.data;
  schema('AssessmentResult', result);
  assert.equal(Number(result.totalScore), 100);
  assert.equal(result.passed, true);
  const stats = (await call('get',
    `/progress/stats/weekly?courseId=${course.id}&from=${dateAfter(-1)}&timezone=UTC&breakdown=true`,
  ).expect(200)).body.data;
  schema('Stats', stats);
  assert.equal(stats.breakdown.gradedAssessments, 1);
  assert.equal(stats.breakdown.averageAssessmentScore, 100);
  await call('get', `${path}/result`, undefined, 'other').expect(404);
  assert.deepEqual((await call('put', responsePath, save).expect(200)).body.data, saved);
  const rows = (
    await db.query('SELECT count(*)::int AS count FROM learning.learning_activities WHERE source_id=$1', [attempt.id])
  ).rows;
  assert.equal(rows[0].count, 1);
});

test('speaking answers take an uploaded recording and the expiry job submits abandoned attempts once', async () => {
  const imported = (
    await db.query("SELECT id FROM learning.learning_content_imports WHERE manifest_key = 'hung-modules-tests'")
  ).rows[0];
  const unit = (await db.query('SELECT id FROM learning.learning_units WHERE course_id = $1', [course.id])).rows[0];
  const bank = await add('learning_lessons', {
    course_id: course.id,
    unit_id: unit.id,
    language_code: 'en',
    stable_key: randomUUID(),
    revision: 1,
    title: 'Speaking bank',
    skill: 'speaking',
    purpose: 'assessment_bank',
    position: 3,
    estimated_minutes: 5,
    import_id: imported.id,
    content: '{}',
  });
  const exercise = await add('learning_exercises', {
    lesson_id: bank.id,
    course_id: course.id,
    language_code: 'en',
    type: 'speaking',
    skill: 'speaking',
    difficulty: 'basic',
    prompt: 'Describe your hometown',
    options: '[]',
    guidance: '{}',
    estimated_minutes: 2,
    position: 1,
  });
  await db.query("UPDATE learning.learning_lessons SET status='published', published_at=now() WHERE id=$1", [bank.id]);
  const rubric = await add('learning_rubrics', {
    stable_key: 'speaking-rubric',
    version: 1,
    skill: 'speaking',
    criteria: JSON.stringify([
      { id: randomUUID(), title: 'Phát âm', description: 'Phát âm rõ ràng.', internal: 'Private note' },
      randomUUID(), randomUUID(), randomUUID(),
    ]),
    import_id: imported.id,
  });
  const speaking = await add('learning_assessments', {
    course_id: course.id,
    stable_key: 'speaking-check',
    revision: 1,
    kind: 'periodic',
    blueprint_key: 'speaking',
    blueprint_version: 1,
    blueprint: '{}',
    title: 'Speaking check',
    duration_minutes: 5,
    import_id: imported.id,
  });
  const section = await add('learning_assessment_sections', {
    assessment_id: speaking.id,
    course_id: course.id,
    skill: 'speaking',
    rubric_id: rubric.id,
    duration_minutes: 5,
    position: 1,
  });
  const speakingItem = await add('learning_assessment_items', {
    assessment_id: speaking.id,
    course_id: course.id,
    section_id: section.id,
    exercise_id: exercise.id,
    points: 1,
    position: 1,
  });
  await db.query("UPDATE learning.learning_assessments SET status='published', published_at=now() WHERE id=$1", [
    speaking.id,
  ]);
  const speakingAssignment = await add('learning_assessment_assignments', {
    assessment_id: speaking.id,
    course_id: course.id,
    user_id: learner,
    occurrence_key: 'speaking',
    opens_at: new Date(Date.now() - 60000),
    due_at: new Date(Date.now() + 3600000),
  });
  const media = async (owner, { purpose = 'assessment', status = 'ready' } = {}) =>
    add('learning_media_objects', {
      owner_id: owner,
      purpose,
      storage_key: `${owner}/${randomUUID()}.wav`,
      content_type: 'audio/wav',
      size_bytes: 4096,
      duration_ms: 60000,
      status,
      consented_at: new Date(),
      expires_at: new Date(Date.now() + 3600000),
    });

  const start = { clientRequestId: 'start-speaking' };
  const attempt = (await call('post', `/assessments/assignments/${speakingAssignment.id}/attempts`, start).expect(200))
    .body.data;
  const path = `/assessments/attempts/${attempt.id}`;
  const content = (await call('get', `${path}/content`).expect(200)).body.data;
  schema('AssessmentContent', content);
  assert.equal(content.sections[0].items[0].type, 'speaking');
  assert.equal(content.sections[0].items[0].answerable, true);
  assert.deepEqual(content.rubrics, [{
    skill: 'speaking', criteria: [{ title: 'Phát âm', description: 'Phát âm rõ ràng.' }],
  }]);

  const responsePath = `${path}/responses/${speakingItem.id}`;
  const save = (body) => call('put', responsePath, { expectedVersion: 0, ...body });
  await save({ value: 'spoken text', clientRequestId: 'speak-text' }).expect(422);
  await save({ clientRequestId: 'speak-nothing' }).expect(422);
  await save({ mediaId: (await media(other)).id, clientRequestId: 'speak-other' }).expect(404);
  await save({
    mediaId: (await media(learner, { purpose: 'pronunciation' })).id,
    clientRequestId: 'speak-pron',
  }).expect(404);
  await save({ mediaId: (await media(learner, { status: 'pending' })).id, clientRequestId: 'speak-pending' }).expect(
    409,
  );
  const recording = await media(learner);
  const saved = (await save({ mediaId: recording.id.toUpperCase(), clientRequestId: 'speak-ok' }).expect(200)).body
    .data;
  assert.deepEqual((await save({ mediaId: recording.id, clientRequestId: 'speak-ok' }).expect(200)).body.data, saved);
  const reloaded = (await call('get', `${path}/content`).expect(200)).body.data;
  assert.deepEqual(reloaded.sections[0].items[0].response, { mediaId: recording.id, version: saved.version });
  const resumed = (await call('post', `/assessments/assignments/${speakingAssignment.id}/attempts`, start).expect(200))
    .body.data;
  schema('AssessmentAttempt', resumed);
  assert.deepEqual(resumed.responses, [{ itemId: speakingItem.id, mediaId: recording.id }]);
  const assignments = async () =>
    (await call('get', '/assessments/assignments/me').expect(200)).body.data.find(({ id }) => id === speakingAssignment.id);
  const activeAssignment = await assignments();
  schema('Assignment', activeAssignment);
  assert.equal(activeAssignment.latestAttemptExpiresAt, attempt.expiresAt);
  assert.equal(activeAssignment.latestAttemptTimedOut, false);
  const otherDevice = await call('post', `/assessments/assignments/${speakingAssignment.id}/attempts`, {
    clientRequestId: 'speaking-resume-other-device',
  }).expect(200);
  assert.equal(otherDevice.body.data.id, attempt.id);
  // A multiple-choice item cannot take a recording.
  const readingAttempt = (
    await db.query('SELECT id FROM learning.learning_assessment_attempts WHERE assessment_id = $1', [assessment.id])
  ).rows[0];
  if (readingAttempt) {
    await call('put', `/assessments/attempts/${readingAttempt.id}/responses/${item.id}`, {
      mediaId: recording.id,
      expectedVersion: 0,
      clientRequestId: 'mc-media',
    }).expect((response) => assert.ok([409, 422].includes(response.status)));
  }

  // The learner walks away: time runs out with the recording saved and no submit.
  await db.query(
    `UPDATE learning.learning_assessment_attempts
    SET started_at = now() - interval '10 minutes', expires_at = now() - interval '1 minute' WHERE id = $1`,
    [attempt.id],
  );
  await call('get', `${path}/content`).expect(409);
  const expiredAssignment = await assignments();
  assert.equal(expiredAssignment.latestAttemptId, attempt.id);
  assert.equal(expiredAssignment.latestAttemptStatus, 'in_progress');
  assert.equal(expiredAssignment.latestAttemptTimedOut, true);
  const expiredResume = await call('post', `/assessments/assignments/${speakingAssignment.id}/attempts`, {
    clientRequestId: 'speaking-expired-resume',
  }).expect(409);
  assert.equal(expiredResume.body.error.code, 'CONFLICT');
  assert.equal(expiredResume.body.error.details[0].field, 'attempt.expiresAt');
  assert.deepEqual(await runAssessmentExpiryOnce({ pool }), { submitted: 1, failed: 0 });
  assert.deepEqual(await runAssessmentExpiryOnce({ pool }), { submitted: 0, failed: 0 });
  const finished = (
    await db.query(
      `SELECT status, submitted_at = expires_at AS "onDeadline" FROM learning.learning_assessment_attempts WHERE id = $1`,
      [attempt.id],
    )
  ).rows[0];
  // The speaking section waits for a reviewer; the recording stays attached for grading.
  assert.deepEqual(finished, { status: 'pending_review', onDeadline: true });
  const activities = (
    await db.query(
      "SELECT count(*)::int AS n FROM learning.learning_activities WHERE source_id = $1 AND kind = 'assessment'",
      [attempt.id],
    )
  ).rows[0];
  assert.equal(activities.n, 1);
  const result = (await call('get', `${path}/result`).expect(200)).body.data;
  assert.equal(result.status, 'pending_review');
  assert.deepEqual(result.rubrics, content.rubrics);

  // An answered recording is kept by the media cleanup even after its upload window ends.
  await db.query(
    `UPDATE learning.learning_media_objects SET created_at = now() - interval '2 days',
    expires_at = now() - interval '1 day' WHERE id = $1`,
    [recording.id],
  );
  const removedKeys = [];
  const fakeStorage = {
    requireConfigured() {},
    async remove(key) {
      removedKeys.push(key);
    },
  };
  await runMediaCleanupOnce({ storage: fakeStorage, pool });
  assert.ok(!removedKeys.includes(recording.storage_key));
  const kept = (await db.query('SELECT status FROM learning.learning_media_objects WHERE id = $1', [recording.id]))
    .rows[0];
  assert.equal(kept.status, 'ready');

  // Retention: 90 days after the final result the answer and the recording link go, the score stays.
  // The reviewer's score for the only section is what makes the attempt graded (40 < pass_total 60).
  await db.query(
    `UPDATE learning.learning_assessment_section_results
    SET score = 40, status = 'graded' WHERE attempt_id = $1 AND section_id = $2`,
    [attempt.id, section.id],
  );
  await db.query(
    `UPDATE learning.learning_assessment_attempts
    SET status = 'graded', total_score = 40, passed = false, final_graded_at = now() - interval '91 days',
      purge_after = now() - interval '91 days' + interval '90 days' WHERE id = $1`,
    [attempt.id],
  );
  assert.deepEqual(await runAssessmentPurgeOnce({ pool }), { purged: 1, failed: 0 });
  assert.deepEqual(await runAssessmentPurgeOnce({ pool }), { purged: 0, failed: 0 });
  const purgedRows = (
    await db.query(
      `SELECT r.answer, r.media_id AS "mediaId", r.purged_at IS NOT NULL AS purged,
        t.purged_at IS NOT NULL AS "attemptPurged", t.total_score::float8 AS score
      FROM learning.learning_assessment_responses r
      JOIN learning.learning_assessment_attempts t ON t.id = r.attempt_id
      WHERE r.attempt_id = $1`,
      [attempt.id],
    )
  ).rows;
  assert.deepEqual(purgedRows, [
    { answer: null, mediaId: null, purged: true, attemptPurged: true, score: 40 },
  ]);
  // Now that nothing points at the file, the next cleanup run deletes it.
  await runMediaCleanupOnce({ storage: fakeStorage, pool });
  assert.ok(removedKeys.includes(recording.storage_key));
});

test('a failed assessment can be retaken once, and the assignment completes with its final result', async () => {
  assert.equal(MAX_ATTEMPTS, 2);
  const passedAssignment = (
    await db.query('SELECT status FROM learning.learning_assessment_assignments WHERE id = $1', [assignment.id])
  ).rows[0];
  assert.equal(passedAssignment.status, 'completed', 'a passed final result completes the assignment');

  const retake = await add('learning_assessment_assignments', {
    assessment_id: assessment.id,
    course_id: course.id,
    user_id: learner,
    occurrence_key: 'retake',
    opens_at: new Date(Date.now() - 60000),
    due_at: new Date(Date.now() + 3600000),
  });
  const attemptsPath = `/assessments/assignments/${retake.id}/attempts`;
  const listed = async () =>
    (await call('get', '/assessments/assignments/me').expect(200)).body.data.find(({ id }) => id === retake.id);
  const fail = async (key) => {
    const attempt = (await call('post', attemptsPath, { clientRequestId: `start-${key}` }).expect(200)).body.data;
    const path = `/assessments/attempts/${attempt.id}`;
    await call('put', `${path}/responses/${item.id}`, { value: 'no', expectedVersion: 0, clientRequestId: `save-${key}` }).expect(200);
    assert.equal((await call('post', `${path}/submit`, { clientRequestId: `submit-${key}` }).expect(200)).body.data.status, 'graded');
    return attempt;
  };

  const fresh = await listed();
  schema('Assignment', fresh);
  assert.deepEqual(
    [fresh.kind, fresh.attemptCount, fresh.maxAttempts, fresh.latestAttemptId, fresh.latestAttemptStatus, fresh.canRetake],
    ['periodic', 0, 2, null, null, false],
  );

  const first = await fail('first-try');
  const afterFirst = await listed();
  assert.deepEqual(
    [afterFirst.status, afterFirst.attemptCount, afterFirst.latestAttemptId, afterFirst.latestAttemptStatus, afterFirst.canRetake],
    ['assigned', 1, first.id, 'graded', true],
  );
  const firstResult = (await call('get', `/assessments/attempts/${first.id}/result`).expect(200)).body.data;
  schema('AssessmentResult', firstResult);
  assert.deepEqual(
    [firstResult.passed, firstResult.canRetake, firstResult.scoresHidden, firstResult.assignmentId],
    [false, true, false, retake.id],
  );

  const second = await fail('second-try');
  assert.notEqual(second.id, first.id);
  const done = await listed();
  assert.deepEqual([done.status, done.attemptCount, done.latestAttemptId, done.canRetake], ['completed', 2, second.id, false]);
  assert.equal((await call('get', `/assessments/attempts/${first.id}/result`).expect(200)).body.data.canRetake, false);
  await call('post', attemptsPath, { clientRequestId: 'start-third-try' }).expect(409);
});

test('a module final hides every score from its learner until the final result', () => {
  const sections = [{ skill: 'reading', score: 80 }, { skill: 'writing', score: null }];
  const attempt = { id: randomUUID(), assignmentId: randomUUID(), status: 'pending_review', kind: 'module_final', totalScore: null, passed: null };
  const hidden = toResult({ attempt, sections }, { learner: true });
  assert.equal(hidden.scoresHidden, true);
  assert.deepEqual(hidden.sections, [{ skill: 'reading', score: null }, { skill: 'writing', score: null }]);
  assert.deepEqual(toResult({ attempt, sections }).sections, sections, 'reviewers keep seeing section scores');
  assert.deepEqual(toResult({ attempt: { ...attempt, kind: 'periodic' }, sections }, { learner: true }).sections, sections);
  const graded = toResult({ attempt: { ...attempt, status: 'graded', totalScore: 70, passed: true }, sections }, { learner: true });
  assert.deepEqual([graded.scoresHidden, graded.totalScore, graded.sections], [false, 70, sections]);
});

test('new objective types are saved and graded, and a blank essay section scores 0 so the result is final', async () => {
  const imported = (
    await db.query("SELECT id FROM learning.learning_content_imports WHERE manifest_key = 'hung-modules-tests'")
  ).rows[0];
  const unit = (await db.query('SELECT id FROM learning.learning_units WHERE course_id = $1', [course.id])).rows[0];
  const bankLesson = (skill, position) =>
    add('learning_lessons', {
      course_id: course.id,
      unit_id: unit.id,
      language_code: 'en',
      stable_key: randomUUID(),
      revision: 1,
      title: `${skill} bank`,
      skill,
      purpose: 'assessment_bank',
      position,
      estimated_minutes: 5,
      import_id: imported.id,
      content: '{}',
    });
  const reading = await bankLesson('reading', 10);
  const writingBank = await bankLesson('writing', 11);
  const exercise = async (lesson, type, skill, position, options, grading, normalization = {}) => {
    const row = await add('learning_exercises', {
      lesson_id: lesson.id,
      course_id: course.id,
      language_code: 'en',
      type,
      skill,
      difficulty: 'basic',
      prompt: `${type} prompt`,
      options: JSON.stringify(options),
      guidance: '{}',
      estimated_minutes: 1,
      position,
    });
    if (grading) {
      await add('learning_exercise_keys', {
        exercise_id: row.id,
        grading: JSON.stringify(grading),
        explanation: 'Private key',
        normalization_policy: JSON.stringify(normalization),
      });
    }
    return row;
  };
  const tfng = await exercise(reading, 'true_false_not_given', 'reading', 1, [], { answer: 'false' });
  const matching = await exercise(
    reading,
    'matching',
    'reading',
    2,
    [
      { id: 'l1', text: 'cat', side: 'left' },
      { id: 'l2', text: 'dog', side: 'left' },
      { id: 'r1', text: 'mèo' },
      { id: 'r2', text: 'chó' },
      { id: 'r3', text: 'gà' },
    ],
    { pairs: { l1: 'r1', l2: 'r2' } },
  );
  const short = await exercise(reading, 'short_answer', 'reading', 3, [], { acceptedAnswers: ['Paris'] });
  const essay = await exercise(writingBank, 'writing', 'writing', 1, [], null);
  for (const lesson of [reading, writingBank]) {
    await db.query("UPDATE learning.learning_lessons SET status='published', published_at=now() WHERE id=$1", [lesson.id]);
  }
  const rubric = await add('learning_rubrics', {
    stable_key: 'writing-rubric-blank',
    version: 1,
    skill: 'writing',
    criteria: JSON.stringify([randomUUID(), randomUUID(), randomUUID(), randomUUID()]),
    import_id: imported.id,
  });
  const exam = await add('learning_assessments', {
    course_id: course.id,
    stable_key: 'new-types',
    revision: 1,
    kind: 'periodic',
    blueprint_key: 'new-types',
    blueprint_version: 1,
    blueprint: '{}',
    title: 'New item types',
    duration_minutes: 10,
    import_id: imported.id,
  });
  const readingSection = await add('learning_assessment_sections', {
    assessment_id: exam.id,
    course_id: course.id,
    skill: 'reading',
    duration_minutes: 5,
    position: 1,
  });
  const writingSection = await add('learning_assessment_sections', {
    assessment_id: exam.id,
    course_id: course.id,
    skill: 'writing',
    rubric_id: rubric.id,
    duration_minutes: 5,
    position: 2,
  });
  const items = {};
  for (const [name, row, section, position] of [
    ['tfng', tfng, readingSection, 1],
    ['matching', matching, readingSection, 2],
    ['short', short, readingSection, 3],
    ['essay', essay, writingSection, 1],
  ]) {
    items[name] = await add('learning_assessment_items', {
      assessment_id: exam.id,
      course_id: course.id,
      section_id: section.id,
      exercise_id: row.id,
      points: 1,
      position,
    });
  }
  await db.query("UPDATE learning.learning_assessments SET status='published', published_at=now() WHERE id=$1", [exam.id]);
  const examAssignment = await add('learning_assessment_assignments', {
    assessment_id: exam.id,
    course_id: course.id,
    user_id: learner,
    occurrence_key: 'new-types',
    opens_at: new Date(Date.now() - 60000),
    due_at: new Date(Date.now() + 3600000),
  });

  const attempt = (
    await call('post', `/assessments/assignments/${examAssignment.id}/attempts`, { clientRequestId: 'start-new-types' }).expect(200)
  ).body.data;
  const path = `/assessments/attempts/${attempt.id}`;
  const content = (await call('get', `${path}/content`).expect(200)).body.data;
  schema('AssessmentContent', content);
  const byId = Object.fromEntries(content.sections.flatMap((section) => section.items).map((item) => [item.id, item]));
  assert.ok(Object.values(byId).every((item) => item.answerable));
  assert.deepEqual(byId[items.tfng.id].options.map(({ id }) => id), ['true', 'false', 'not_given']);
  assert.deepEqual(byId[items.matching.id].prompts, [
    { id: 'l1', text: 'cat' },
    { id: 'l2', text: 'dog' },
  ]);
  assert.deepEqual(byId[items.matching.id].options.map(({ id }) => id), ['r1', 'r2', 'r3']);
  assert.ok(!JSON.stringify(content).includes('"side"'), 'the authoring column marker stays on the server');
  assert.deepEqual(byId[items.short.id].options, []);

  const save = (item, value, key) =>
    call('put', `${path}/responses/${item.id}`, { value, expectedVersion: 0, clientRequestId: key });
  await save(items.tfng, 'maybe', 'tfng-bad').expect(422);
  await save(items.matching, { l1: 'r1', l2: 'r1' }, 'matching-bad').expect(422);
  await save(items.short, '   ', 'short-bad').expect(422);
  await save(items.tfng, 'false', 'tfng-ok').expect(200);
  await save(items.matching, { l1: 'r1', l2: 'r2' }, 'matching-ok').expect(200);
  await save(items.short, '  paris! ', 'short-ok').expect(200);
  const reopened = (await call('get', `${path}/content`).expect(200)).body.data;
  const savedMatching = reopened.sections[0].items.find((item) => item.id === items.matching.id).response;
  assert.deepEqual(savedMatching.value, { l1: 'r1', l2: 'r2' });

  // The essay is left blank: its section scores 0 at once instead of waiting for a reviewer forever.
  const submitted = (await call('post', `${path}/submit`, { clientRequestId: 'submit-new-types' }).expect(200)).body.data;
  assert.equal(submitted.status, 'graded');
  const result = (await call('get', `${path}/result`).expect(200)).body.data;
  schema('AssessmentResult', result);
  assert.deepEqual(result.sections, [
    { skill: 'reading', score: 100 },
    { skill: 'writing', score: 0 },
  ]);
  assert.equal(result.passed, false);
  assert.equal(Number(result.totalScore), 75);
});

test('planner schedules assigned tests and pronunciation after its lesson, credits both, and follows the reminder lead', async () => {
  // This file's English language only offers a few features; pronunciation is switched on for this test.
  await db.query(
    `UPDATE learning.learning_languages SET capabilities = jsonb_set(capabilities, '{features,pronunciation}', 'true') WHERE code = 'en'`,
  );
  try {
    await plannerScope();
  } finally {
    await db.query(`UPDATE learning.learning_languages SET capabilities = capabilities #- '{features,pronunciation}' WHERE code = 'en'`);
  }
});

async function plannerScope() {
  const target = await plannerCourse('planner-scope');
  const as = (method, path, body) => call(method, path, body, 'other');
  const plan = async () => (await as('get', target.base).expect(200)).body.data;
  const imported = (
    await db.query('SELECT import_id FROM learning.learning_lessons WHERE course_id = $1 LIMIT 1', [target.id])
  ).rows[0].import_id;
  const lessons = (
    await db.query(
      `SELECT l.id, e.id AS exercise FROM learning.learning_lessons l
      JOIN learning.learning_exercises e ON e.lesson_id = l.id WHERE l.course_id = $1 ORDER BY l.position`,
      [target.id],
    )
  ).rows;
  const speech = await add('learning_pronunciation_tasks', {
    exercise_id: lessons[0].exercise,
    course_id: target.id,
    language_code: 'en',
    reference_text: 'Good morning.',
    sample_audio: 'https://example.invalid/audio/morning.wav',
    rubric_version: 'v1',
    import_id: imported,
  });
  const unit = (await db.query('SELECT id FROM learning.learning_units WHERE course_id = $1', [target.id])).rows[0];
  const bank = await add('learning_lessons', {
    course_id: target.id,
    unit_id: unit.id,
    language_code: 'en',
    stable_key: randomUUID(),
    revision: 1,
    title: 'Scope bank',
    skill: 'reading',
    purpose: 'assessment_bank',
    position: 9,
    estimated_minutes: 5,
    import_id: imported,
    content: '{}',
  });
  const question = await add('learning_exercises', {
    lesson_id: bank.id,
    course_id: target.id,
    language_code: 'en',
    type: 'multiple_choice',
    skill: 'reading',
    difficulty: 'basic',
    prompt: 'Choose',
    options: JSON.stringify([
      { id: 'yes', text: 'Yes' },
      { id: 'no', text: 'No' },
    ]),
    guidance: '{}',
    estimated_minutes: 1,
    position: 1,
  });
  await add('learning_exercise_keys', { exercise_id: question.id, grading: JSON.stringify({ answer: 'yes' }), explanation: 'Key' });
  await db.query("UPDATE learning.learning_lessons SET status='published', published_at=now() WHERE id=$1", [bank.id]);
  const exam = await add('learning_assessments', {
    course_id: target.id,
    stable_key: 'scope-check',
    revision: 1,
    kind: 'periodic',
    blueprint_key: 'scope',
    blueprint_version: 1,
    blueprint: '{}',
    title: 'Scope check',
    duration_minutes: 20,
    import_id: imported,
  });
  const section = await add('learning_assessment_sections', {
    assessment_id: exam.id,
    course_id: target.id,
    skill: 'reading',
    duration_minutes: 20,
    position: 1,
  });
  await add('learning_assessment_items', {
    assessment_id: exam.id,
    course_id: target.id,
    section_id: section.id,
    exercise_id: question.id,
    points: 1,
    position: 1,
  });
  await db.query("UPDATE learning.learning_assessments SET status='published', published_at=now() WHERE id=$1", [exam.id]);
  const assignment = await add('learning_assessment_assignments', {
    assessment_id: exam.id,
    course_id: target.id,
    user_id: other,
    occurrence_key: 'scope',
    opens_at: new Date(Date.now() - 60000),
    due_at: new Date(Date.now() + 4 * 86400000),
  });

  const day = dateAfter(2);
  const generate = async () =>
    (
      await as('post', `${target.base}/tasks/generate`, { from: day, to: day, expectedVersion: (await plan()).version }).expect(
        200,
      )
    ).body.data;
  const tasks = await generate();
  tasks.forEach((task) => schema('PlanTask', task));
  const byKind = (kind) => tasks.filter((task) => task.kind === kind);
  assert.equal(byKind('assessment').length, 1);
  const examTask = byKind('assessment')[0];
  assert.deepEqual(
    [examTask.assessmentId, examTask.estimatedMinutes, examTask.title, examTask.pronunciationTaskId],
    [exam.id, 20, 'Scope check', null],
  );
  assert.ok(Date.parse(examTask.endsAt) <= Date.parse(assignment.due_at));
  const linked = (
    await db.query('SELECT plan_task_id FROM learning.learning_assessment_assignments WHERE id = $1', [assignment.id])
  ).rows[0].plan_task_id;
  assert.equal(linked, examTask.id);
  const [speechTask] = byKind('pronunciation');
  assert.deepEqual([speechTask.pronunciationTaskId, speechTask.estimatedMinutes, speechTask.lessonId], [speech.id, 5, null]);
  const firstLesson = byKind('lesson').find((task) => task.lessonId === lessons[0].id);
  assert.ok(Date.parse(speechTask.startsAt) >= Date.parse(firstLesson.endsAt), 'pronunciation comes after its lesson');
  assert.equal(byKind('pronunciation').length, 1, 'only the lesson with a pronunciation task gets one');

  const again = await generate();
  assert.equal(again.length, tasks.length, 'generating again plans nothing twice');

  // Reminders follow the learner's lead time, and changing it moves the pending ones.
  const reminders = async () =>
    (
      await db.query(
        `SELECT e.scheduled_at AS at, t.scheduled_at AS starts FROM learning.learning_notification_events e
        JOIN learning.learning_plan_tasks t ON t.id = e.task_id
        WHERE e.user_id = $1 AND t.plan_id = $2 AND e.status = 'pending' AND e.type = 'study_reminder'`,
        [other, examTask.planId],
      )
    ).rows.map(({ at, starts }) => (starts - at) / 60000);
  assert.ok((await reminders()).length >= tasks.length);
  assert.ok((await reminders()).every((minutes) => minutes === 15));
  const prefs = (await as('get', '/notifications/preferences').expect(200)).body.data;
  assert.equal(prefs.reminderLeadMinutes, 15);
  const body = { enabled: true, timezone: prefs.timezone, quietStart: prefs.quietStart, quietEnd: prefs.quietEnd };
  await as('put', '/notifications/preferences', { ...body, reminderLeadMinutes: 7 }).expect(422);
  const updated = (await as('put', '/notifications/preferences', { ...body, reminderLeadMinutes: 30 }).expect(200)).body.data;
  schema('NotificationPreferences', updated);
  assert.equal(updated.reminderLeadMinutes, 30);
  assert.ok((await reminders()).every((minutes) => minutes === 30));

  // Practising the pronunciation task and sitting the test complete their tasks.
  const media = await add('learning_media_objects', {
    owner_id: other,
    purpose: 'pronunciation',
    storage_key: `${other}/${randomUUID()}.wav`,
    content_type: 'audio/wav',
    size_bytes: 4096,
    duration_ms: 3000,
    status: 'ready',
    consented_at: new Date(),
    expires_at: new Date(Date.now() + 3600000),
  });
  await add('learning_pronunciation_attempts', {
    task_id: speech.id,
    user_id: other,
    course_id: target.id,
    media_id: media.id,
    client_request_id: randomUUID(),
    payload_hash: 'b'.repeat(64),
    status: 'completed',
    metrics: JSON.stringify({ overall: 80 }),
    word_feedback: '[]',
    evaluator_version: 'test',
    completed_at: new Date(),
  });
  const attempt = (
    await as('post', `/assessments/assignments/${assignment.id}/attempts`, { clientRequestId: 'scope-start' }).expect(200)
  ).body.data;
  await as('put', `/assessments/attempts/${attempt.id}/responses/${(await db.query(
    'SELECT id FROM learning.learning_assessment_items WHERE assessment_id = $1',
    [exam.id],
  )).rows[0].id}`, { value: 'yes', expectedVersion: 0, clientRequestId: 'scope-save' }).expect(200);
  await as('post', `/assessments/attempts/${attempt.id}/submit`, { clientRequestId: 'scope-submit' }).expect(200);
  const after = (
    await as('get', `/planner/tasks?courseId=${target.id}&from=${day}&to=${day}`).expect(200)
  ).body.data;
  const statusOf = (id) => after.find((task) => task.id === id).status;
  assert.equal(statusOf(speechTask.id), 'completed');
  assert.equal(statusOf(examTask.id), 'completed');
}

test('periodic exams preview without creating assignments, roll over once per cycle and return comparable scores', async () => {
  async function prepare(cycle) {
    const target = await plannerCourse(`recurring-${cycle}`);
    const as = (method, url, body) => call(method, url, body, 'other');
    const plan = async () => (await as('get', target.base).expect(200)).body.data;
    const source = (
      await db.query('SELECT unit_id, import_id FROM learning.learning_lessons WHERE course_id = $1 LIMIT 1', [
        target.id,
      ])
    ).rows[0];
    const lesson = await add('learning_lessons', {
      ...source,
      course_id: target.id,
      stable_key: randomUUID(),
      revision: 1,
      language_code: 'en',
      title: 'Recurring exam bank',
      skill: 'reading',
      purpose: 'assessment_bank',
      position: 3,
      estimated_minutes: 10,
      content: '{}',
    });
    const exercise = await add('learning_exercises', {
      lesson_id: lesson.id,
      course_id: target.id,
      language_code: 'en',
      type: 'multiple_choice',
      skill: 'reading',
      difficulty: 'basic',
      prompt: 'Choose',
      position: 1,
      estimated_minutes: 1,
      options: JSON.stringify([
        { id: 'yes', text: 'Yes' },
        { id: 'no', text: 'No' },
      ]),
      guidance: '{}',
    });
    await add('learning_exercise_keys', { exercise_id: exercise.id, grading: '{"answer":"yes"}', explanation: 'Key' });
    await db.query("UPDATE learning.learning_lessons SET status = 'published', published_at = now() WHERE id = $1", [
      lesson.id,
    ]);
    const exam = await add('learning_assessments', {
      course_id: target.id,
      stable_key: 'periodic',
      revision: 1,
      kind: 'periodic',
      blueprint_key: 'reading',
      blueprint_version: 1,
      blueprint: '{}',
      title: 'Recurring reading',
      duration_minutes: 10,
      import_id: lesson.import_id,
    });
    const section = await add('learning_assessment_sections', {
      assessment_id: exam.id,
      course_id: target.id,
      skill: 'reading',
      duration_minutes: 10,
      position: 1,
    });
    const question = await add('learning_assessment_items', {
      assessment_id: exam.id,
      course_id: target.id,
      section_id: section.id,
      exercise_id: exercise.id,
      points: 1,
      position: 1,
    });
    await db.query(
      "UPDATE learning.learning_assessments SET status = 'published', published_at = now() WHERE id = $1",
      [exam.id],
    );
    const current = await plan();
    await as('put', `${target.base}/goals`, {
      expectedVersion: current.version,
      weeklyMinutes: 300,
      targetDate: dateAfter(40),
      assessmentCycle: cycle,
    }).expect(200);
    const occurrences = () =>
      db
        .query(
          'SELECT occurrence_key, opens_at, due_at FROM learning.learning_assessment_assignments WHERE course_id = $1 ORDER BY opens_at',
          [target.id],
        )
        .then((result) => result.rows);
    return { target, as, plan, exam, question, occurrences };
  }

  const weekly = await prepare('weekly');
  const days = { from: dateAfter(1), to: dateAfter(14), expectedVersion: (await weekly.plan()).version };
  const preview = (await weekly.as('post', `${weekly.target.base}/tasks/preview`, days).expect(200)).body.data;
  assert.ok(preview.filter((task) => task.kind === 'assessment').length >= 2);
  assert.deepEqual(await weekly.occurrences(), []);
  const generated = (await weekly.as('post', `${weekly.target.base}/tasks/generate`, days).expect(200)).body.data;
  const first = await weekly.occurrences();
  assert.ok(first.length >= 2);
  assert.ok(first.every((a) => a.occurrence_key.startsWith('periodic:weekly:')));
  assert.ok(generated.filter((task) => task.kind === 'assessment').length >= 2);
  await weekly
    .as('post', `${weekly.target.base}/tasks/generate`, {
      ...days,
      expectedVersion: (await weekly.plan()).version,
    })
    .expect(200);
  assert.deepEqual(await weekly.occurrences(), first);

  const monthly = await prepare('monthly');
  const monthPlan = await monthly.plan();
  await db.query("UPDATE learning.learning_study_plans SET status='active', confirmed_at=now() WHERE id=$1", [
    monthPlan.id,
  ]);
  assert.deepEqual(await scheduleRecurringAssessments({ pool, batchSize: 1 }), { failed: 0 });
  const month = await monthly.occurrences();
  assert.equal(month.length, 1);
  assert.match(month[0].occurrence_key, /^periodic:monthly:\d{4}-\d{2}-01$/);
  assert.deepEqual(await scheduleRecurringAssessments({ pool, batchSize: 1 }), { failed: 0 });
  assert.deepEqual(await monthly.occurrences(), month);
  const assigned = (await monthly.as('get', '/assessments/assignments/me').expect(200)).body.data.find(
    (a) => a.assessmentId === monthly.exam.id,
  );
  const attempt = (
    await monthly
      .as('post', `/assessments/assignments/${assigned.id}/attempts`, {
        clientRequestId: randomUUID(),
      })
      .expect(200)
  ).body.data;
  await monthly
    .as('put', `/assessments/attempts/${attempt.id}/responses/${monthly.question.id}`, {
      value: 'yes',
      expectedVersion: 0,
      clientRequestId: randomUUID(),
    })
    .expect(200);
  await monthly.as('post', `/assessments/attempts/${attempt.id}/submit`, { clientRequestId: randomUUID() }).expect(200);
  const graded = (await monthly.as('get', '/assessments/assignments/me').expect(200)).body.data.find(
    (a) => a.id === assigned.id,
  );
  schema('Assignment', graded);
  assert.equal(graded.latestScore, 100);
  assert.match(graded.comparisonKey, /^[a-f0-9]{32}$/);
});
