import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import {
  endStudySession, getCourseProgress, getLessonProgress, getMonthlyStats, getWeeklyStats,
  heartbeatStudySession, startStudySession,
} from '../src/modules/progress/progress.service.js';

let db, pool, learner, outsider, course, lessons;
const hash = 'c'.repeat(64);
async function add(table, values) {
  const columns = Object.keys(values);
  return (await db.query(`INSERT INTO learning.${table} (${columns.join(',')})
    VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, Object.values(values))).rows[0];
}

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  await db.exec(`BEGIN; ${await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8')} COMMIT;`);
  // withTransaction only needs connect(); PGlite is a single connection.
  pool = { query: (...args) => db.query(...args), async connect() { return { query: (...args) => db.query(...args), release() {} }; } };
  learner = await add('learning_users', { display_name: 'Learner' });
  outsider = await add('learning_users', { display_name: 'Outsider' });
  const imported = await add('learning_content_imports', { manifest_key: 'progress-test', manifest_hash: hash,
    source_references: '[]', authored_by: outsider.id, reviewed_by: learner.id, reviewed_at: new Date(), status: 'approved' });
  const curriculum = await add('learning_curriculum_versions', { language_code: 'en', framework_code: 'supplementary',
    edition: 'test', source_url: 'https://example.invalid', retrieved_on: '2026-09-29', source_hash: hash });
  course = await add('learning_courses', { curriculum_id: curriculum.id, language_code: 'en', slug: 'progress',
    title: 'Progress', status: 'published' });
  const unit = await add('learning_units', { course_id: course.id, title: 'Module', position: 1 });
  lessons = {};
  // Two counted lessons, one supplementary (not counted) and one draft (not counted).
  for (const [position, [key, purpose, publish]] of [['first', 'lesson', true], ['second', 'lesson', true],
    ['extra', 'supplementary', true], ['draft', 'lesson', false]].entries()) {
    const lesson = await add('learning_lessons', { unit_id: unit.id, course_id: course.id, language_code: 'en',
      stable_key: key, revision: 1, title: key, skill: 'reading', purpose, position: position + 1,
      estimated_minutes: 3, import_id: imported.id });
    const exercises = [];
    for (const i of [1, 2]) {
      const exercise = await add('learning_exercises', { lesson_id: lesson.id, course_id: course.id, language_code: 'en',
        type: 'multiple_choice', skill: 'reading', difficulty: 'basic', prompt: 'Pick', estimated_minutes: 1, position: i,
        options: JSON.stringify([{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }]) });
      await add('learning_exercise_keys', { exercise_id: exercise.id, grading: JSON.stringify({ answer: 'a' }), explanation: 'Because' });
      exercises.push(exercise);
    }
    if (publish) await db.query(`UPDATE learning.learning_lessons SET status = 'published', published_at = now() WHERE id = $1`, [lesson.id]);
    lessons[key] = { ...lesson, exercises };
  }
  await add('learning_enrollments', { user_id: learner.id, course_id: course.id });
  // Full attempt on the first lesson: 1 of 2 correct.
  await add('learning_attempts', { user_id: learner.id, course_id: course.id, lesson_id: lessons.first.id, content_version: 1,
    client_request_id: randomUUID(), payload_hash: hash, result: '{}', correct_items: 1, total_items: 2,
    answers: JSON.stringify(lessons.first.exercises.map((e) => ({ exerciseId: e.id, value: 'a' }))) });
  // Unfinished mobile run on the second lesson: wrong first answer, then a correct retry.
  const session = await add('learning_practice_sessions', { user_id: learner.id, course_id: course.id,
    lesson_id: lessons.second.id, content_version: 1, client_request_id: randomUUID(), payload_hash: hash });
  const exercise = lessons.second.exercises[0];
  const answer = (correct, retry = null) => add('learning_practice_answers', { session_id: session.id, lesson_id: lessons.second.id,
    exercise_id: exercise.id, client_request_id: randomUUID(), payload_hash: hash, retry_of_answer_id: retry,
    answer: JSON.stringify('a'), is_correct: correct });
  await answer(true, (await answer(false)).id);
});
after(async () => { await db?.close(); });

const call = (fn, input, user = learner) => fn({ user, input, pool });
const rejectsWith = (promise, status, code) => assert.rejects(promise, (error) => error.status === status && error.code === code);
const today = new Date().toISOString().slice(0, 10);
const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

test('course progress counts published lessons by stable key and requires enrollment', async () => {
  assert.deepEqual(await call(getCourseProgress, { params: { courseId: course.id } }),
    { courseId: course.id, completedLessons: 1, totalLessons: 2, percent: 50 });
  await rejectsWith(call(getCourseProgress, { params: { courseId: course.id } }, outsider), 403, 'FORBIDDEN');
  await rejectsWith(call(getCourseProgress, { params: { courseId: randomUUID() } }), 404, 'NOT_FOUND');
});

test('lesson progress reports completed, unfinished and untouched lessons', async () => {
  const first = await call(getLessonProgress, { params: { lessonId: lessons.first.id } });
  assert.equal(first.status, 'completed');
  assert.deepEqual({ ...first, completedAt: undefined }, { lessonId: lessons.first.id, completedAt: undefined,
    attemptCount: 1, bestScore: 50, status: 'completed' });
  assert.deepEqual(await call(getLessonProgress, { params: { lessonId: lessons.second.id } }),
    { lessonId: lessons.second.id, completedAt: null, attemptCount: 0, bestScore: null, status: 'in_progress' });
  assert.equal((await call(getLessonProgress, { params: { lessonId: lessons.extra.id } })).status, 'not_started');
  await rejectsWith(call(getLessonProgress, { params: { lessonId: lessons.draft.id } }), 404, 'NOT_FOUND');
});

test('study sessions are idempotent, credit only confirmed time and close when silent', async () => {
  const body = { courseId: course.id, clientRequestId: randomUUID() };
  const first = await call(startStudySession, { body });
  assert.equal(first.status, 'active');
  assert.equal((await call(startStudySession, { body })).id, first.id, 'retry returns the same session');
  await rejectsWith(call(startStudySession, { body: { ...body, resourceKind: 'review' } }), 409, 'CONFLICT');
  await rejectsWith(call(startStudySession, { body: { ...body, clientRequestId: randomUUID() } }, outsider), 403, 'FORBIDDEN');

  // Pretend the session started a minute ago and the last heartbeat was 40 s ago.
  await db.query(`UPDATE learning.learning_study_sessions SET started_at = started_at - interval '60 seconds',
    last_heartbeat_at = last_heartbeat_at - interval '40 seconds' WHERE id = $1`, [first.id]);
  const beat = await call(heartbeatStudySession, { params: { sessionId: first.id }, body: { activeSeconds: 30 } });
  assert.deepEqual([beat.status, beat.activeSeconds], ['active', 30]);
  const capped = await call(heartbeatStudySession, { params: { sessionId: first.id }, body: { activeSeconds: 120 } });
  assert.equal(capped.activeSeconds, 30, 'no credit beyond the time since the last heartbeat');

  await db.query(`UPDATE learning.learning_study_sessions SET started_at = started_at - interval '300 seconds',
    last_heartbeat_at = last_heartbeat_at - interval '200 seconds' WHERE id = $1`, [first.id]);
  const silent = await call(heartbeatStudySession, { params: { sessionId: first.id }, body: { activeSeconds: 30 } });
  assert.deepEqual([silent.status, silent.activeSeconds], ['ended', 30]);
  await rejectsWith(call(heartbeatStudySession, { params: { sessionId: first.id }, body: { activeSeconds: 30 } }), 409, 'CONFLICT');
  assert.equal((await call(endStudySession, { params: { sessionId: first.id } })).status, 'ended');

  const second = await call(startStudySession, { body: { courseId: course.id, clientRequestId: randomUUID() } });
  const third = await call(startStudySession, { body: { courseId: course.id, clientRequestId: randomUUID(), resourceKind: 'review' } });
  assert.notEqual(second.id, third.id);
  assert.equal((await call(endStudySession, { params: { sessionId: second.id } })).status, 'ended', 'a new session closes the open one');
  assert.equal((await call(endStudySession, { params: { sessionId: third.id } })).status, 'ended');
  await rejectsWith(call(endStudySession, { params: { sessionId: third.id } }, outsider), 404, 'NOT_FOUND');
});

test('weekly and monthly stats count time, completions and first answers in the range', async () => {
  const weekly = await call(getWeeklyStats, { query: { from: yesterday, timezone: 'Asia/Ho_Chi_Minh' } });
  assert.equal(weekly.to > today, true);
  // Attempt 1/2 plus the first mobile answer 0/1 (the retry is ignored) = 1/3.
  assert.deepEqual({ ...weekly, to: undefined }, { from: yesterday, to: undefined, timezone: 'Asia/Ho_Chi_Minh',
    activeSeconds: 30, completedLessons: 1, reviewedLexemes: 0, accuracy: 33.3 });
  const detailed = await call(getWeeklyStats, {
    query: { from: yesterday, timezone: 'Asia/Ho_Chi_Minh', breakdown: 'true' },
  });
  assert.equal(detailed.breakdown.days.length, 7);
  assert.equal(detailed.breakdown.days[0].date, yesterday);
  assert.equal(detailed.breakdown.days.reduce((sum, day) => sum + day.activeSeconds, 0), 30);
  assert.equal(detailed.breakdown.gradedAssessments, 0);
  assert.equal(detailed.breakdown.averageAssessmentScore, null);
  const filtered = await call(getMonthlyStats, { query: { from: yesterday, timezone: 'UTC', courseId: course.id } });
  assert.equal(filtered.completedLessons, 1);
  const past = await call(getWeeklyStats, { query: { from: '2020-01-01', timezone: 'UTC' } });
  assert.deepEqual([past.to, past.activeSeconds, past.completedLessons, past.accuracy], ['2020-01-08', 0, 0, null]);
  assert.equal((await call(getMonthlyStats, { query: { from: '2026-01-31', timezone: 'UTC' } })).to, '2026-02-28');
  const month = await call(getMonthlyStats, {
    query: { from: '2026-01-31', timezone: 'UTC', breakdown: 'true', courseId: course.id },
  });
  assert.equal(month.breakdown.days.length, 28);
  assert.deepEqual(month.breakdown.days.at(-1), { date: '2026-02-27', activeSeconds: 0 });
  await rejectsWith(call(getWeeklyStats, { query: { from: today, timezone: 'Mars/Olympus' } }), 422, 'VALIDATION_ERROR');
});

test('stats reject UTC offsets and dates outside the supported range', async () => {
  // PostgreSQL reads "+07:00" as UTC-7, the opposite of Intl.
  for (const timezone of ['+07:00', '-0500', '−07:00']) {
    await rejectsWith(call(getWeeklyStats, { query: { from: today, timezone } }), 422, 'VALIDATION_ERROR');
  }
  for (const from of ['9999-12-31', '0050-01-01', '1969-12-31', '2100-01-01']) {
    await rejectsWith(call(getWeeklyStats, { query: { from, timezone: 'UTC' } }), 422, 'VALIDATION_ERROR');
    await rejectsWith(call(getMonthlyStats, { query: { from, timezone: 'UTC' } }), 422, 'VALIDATION_ERROR');
  }
  assert.equal((await call(getMonthlyStats, { query: { from: '2099-12-31', timezone: 'UTC' } })).to, '2100-01-31');
});

test('stats count each regular lesson once, like course progress', async () => {
  const attempt = (lesson, revision = 1) => add('learning_attempts', { user_id: learner.id, course_id: course.id,
    lesson_id: lesson.id, content_version: revision, client_request_id: randomUUID(), payload_hash: hash, result: '{}',
    correct_items: lesson.exercises.length, total_items: lesson.exercises.length, answers: JSON.stringify(lesson.exercises.map((e) => ({ exerciseId: e.id, value: 'a' }))) });
  // A retake, a newer revision of the same lesson and a supplementary lesson add no completed lesson.
  await attempt(lessons.first);
  const revision = await add('learning_lessons', { unit_id: lessons.first.unit_id, course_id: course.id, language_code: 'en',
    stable_key: 'first', revision: 2, supersedes_id: lessons.first.id, title: 'first v2', skill: 'reading', purpose: 'lesson',
    position: 9, estimated_minutes: 3, import_id: lessons.first.import_id });
  const exercise = await add('learning_exercises', { lesson_id: revision.id, course_id: course.id, language_code: 'en',
    type: 'multiple_choice', skill: 'reading', difficulty: 'basic', prompt: 'Pick', estimated_minutes: 1, position: 1,
    options: JSON.stringify([{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }]) });
  await attempt({ ...revision, exercises: [exercise] }, 2);
  await attempt(lessons.extra);

  const weekly = await call(getWeeklyStats, { query: { from: yesterday, timezone: 'UTC', courseId: course.id } });
  const progress = await call(getCourseProgress, { params: { courseId: course.id } });
  assert.deepEqual([weekly.completedLessons, progress.completedLessons], [1, 1]);
  await attempt(lessons.second);
  assert.equal((await call(getWeeklyStats, { query: { from: yesterday, timezone: 'UTC' } })).completedLessons, 2);
});

test('study sessions accept readable request IDs and retries return the current state', async () => {
  const body = { courseId: course.id, clientRequestId: 'android-1' };
  const opened = await call(startStudySession, { body });
  assert.equal((await call(startStudySession, { body })).id, opened.id);
  await rejectsWith(call(startStudySession, { body: { courseId: randomUUID(), clientRequestId: 'android-2' } }), 404, 'NOT_FOUND');

  const ended = await call(endStudySession, { params: { sessionId: opened.id } });
  assert.equal(ended.status, 'ended');
  assert.deepEqual(await call(startStudySession, { body }), ended, 'a retry after the end reports the ended session');
});

test('a heartbeat that lost a race neither removes seconds nor moves the heartbeat back', async () => {
  const session = await call(startStudySession, { body: { courseId: course.id, clientRequestId: randomUUID() } });
  // State left by a concurrent heartbeat committed after this transaction's now().
  await db.query(`UPDATE learning.learning_study_sessions SET started_at = started_at - interval '10 seconds',
    last_heartbeat_at = now() + interval '0.4 seconds' WHERE id = $1`, [session.id]);
  const beat = await call(heartbeatStudySession, { params: { sessionId: session.id }, body: { activeSeconds: 30 } });
  assert.deepEqual([beat.status, beat.activeSeconds], ['active', 0]);
  const ended = await call(endStudySession, { params: { sessionId: session.id } });
  assert.equal(ended.status, 'ended');
  const { rows: [row] } = await db.query(`SELECT ended_at >= last_heartbeat_at AS ordered
    FROM learning.learning_study_sessions WHERE id = $1`, [session.id]);
  assert.equal(row.ordered, true);
});
