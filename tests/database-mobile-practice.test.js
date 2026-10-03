import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { isFeatureEnabled } from '../src/modules/features/feature-catalog.js';

let db, migrations, seed, learner, other, legacy, legacyProgress;
const fixtures = {};
const hash = 'c'.repeat(64);
async function add(table, values) {
  const columns = Object.keys(values);
  return (await db.query(`INSERT INTO learning.${table} (${columns.join(',')})
    VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, Object.values(values))).rows[0];
}
async function isolated(work) {
  await db.query('BEGIN');
  try { await work(); } finally { await db.query('ROLLBACK'); }
}
async function rejects(work, pattern) {
  await db.query('SAVEPOINT invalid_write');
  await assert.rejects(work, pattern);
  await db.query('ROLLBACK TO SAVEPOINT invalid_write');
}
async function session(f, user = learner.id) {
  return add('learning_practice_sessions', { user_id: user, course_id: f.course.id,
    lesson_id: f.lesson.id, content_version: 1, client_request_id: randomUUID(), payload_hash: hash });
}
async function answer(s, e, correct = true, retry = null, requestId = randomUUID()) {
  return add('learning_practice_answers', { session_id: s.id, lesson_id: s.lesson_id, exercise_id: e.id,
    client_request_id: requestId, payload_hash: hash, retry_of_answer_id: retry,
    answer: JSON.stringify(e.type === 'ordering' ? ['a', 'b'] : 'a'), is_correct: correct });
}
async function progress(f) {
  return (await db.query('SELECT * FROM learning.learning_lesson_progress WHERE user_id=$1 AND lesson_id=$2',
    [learner.id, f.lesson.id])).rows[0];
}

before(async () => {
  db = new PGlite();
  // This regression verifies the historical upgrade through migration 007.
  migrations = (await readMigrations()).slice(0, 7);
  await applyMigrations(db, migrations.slice(0, 6), sql => db.exec(sql));
  seed = await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8');
  await db.exec(`BEGIN; ${seed} COMMIT;`);
  await db.query(`UPDATE learning.learning_languages SET capabilities=jsonb_set(capabilities,'{features,community}','true')`);
  learner = await add('learning_users', { display_name: 'Learner' });
  other = await add('learning_users', { display_name: 'Other' });
  const imported = await add('learning_content_imports', { manifest_key: 'mobile-test', manifest_hash: hash,
    source_references: '[]', authored_by: learner.id, reviewed_by: other.id, reviewed_at: new Date(), status: 'approved' });
  for (const language of ['en', 'zh']) {
    const curriculum = await add('learning_curriculum_versions', { language_code: language,
      framework_code: 'supplementary', edition: 'test', source_url: 'https://example.invalid',
      retrieved_on: '2026-09-29', source_hash: hash });
    const course = await add('learning_courses', { curriculum_id: curriculum.id, language_code: language,
      slug: 'mobile-' + language, title: 'Mobile writing', feature_flags: '{"community":true,"grammar":false}' });
    const unit = await add('learning_units', { course_id: course.id, title: 'Module', position: 1 });
    const lesson = await add('learning_lessons', { unit_id: unit.id, course_id: course.id, language_code: language,
      stable_key: 'mobile', revision: 1, title: 'Two questions', skill: 'writing', position: 1,
      estimated_minutes: 3, import_id: imported.id });
    const exercises = [];
    for (const [i, type] of ['ordering', 'multiple_choice'].entries()) {
      const e = await add('learning_exercises', { lesson_id: lesson.id, course_id: course.id, language_code: language,
        type, skill: 'writing', difficulty: 'basic', prompt: 'Practice', estimated_minutes: 1, position: i + 1,
        options: JSON.stringify([{ id: 'a', text: language === 'zh' ? '我' : 'I', pinyin: language === 'zh' ? 'wǒ' : null },
          { id: 'b', text: language === 'zh' ? '学习' : 'study' }]) });
      await add('learning_exercise_keys', { exercise_id: e.id,
        grading: JSON.stringify(type === 'ordering' ? { acceptedSequences: [['a', 'b']] } : { answer: 'a' }),
        explanation: 'Reviewed explanation' });
      exercises.push(e);
    }
    await db.query("UPDATE learning.learning_lessons SET status='published',published_at=now() WHERE id=$1", [lesson.id]);
    await add('learning_enrollments', { user_id: learner.id, course_id: course.id });
    fixtures[language] = { course, lesson, exercises };
  }
  const f = fixtures.en;
  legacy = await add('learning_attempts', { user_id: learner.id, course_id: f.course.id, lesson_id: f.lesson.id,
    content_version: 1, client_request_id: randomUUID(), payload_hash: hash,
    answers: JSON.stringify(f.exercises.map(e => ({ exerciseId: e.id, value: 'a' }))),
    result: '{}', correct_items: 1, total_items: 2 });
  legacyProgress = await progress(f);
  await add('learning_community_groups', { language_code: 'en', title: 'Preserve existing group', rules: 'Rules' });
  await applyMigrations(db, migrations, sql => db.exec(sql));
});
after(async () => { await db?.close(); });

test('007 preserves existing attempts/progress/community and disables community for current and fresh data', async () => {
  assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='learning' AND tablename LIKE 'learning_%'")).rows[0].n, 53);
  assert.deepEqual(await progress(fixtures.en), legacyProgress);
  assert.equal((await db.query('SELECT id FROM learning.learning_attempts')).rows[0].id, legacy.id);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM learning.learning_community_groups')).rows[0].n, 1);
  await db.exec(`BEGIN; ${seed} ${seed} COMMIT;`);
  for (const row of (await db.query('SELECT capabilities FROM learning.learning_languages')).rows) {
    assert.equal(isFeatureEnabled('community', row.capabilities, { community: true }), false);
    assert.equal(isFeatureEnabled('writing', row.capabilities), true);
  }
  for (const row of (await db.query('SELECT feature_flags FROM learning.learning_courses')).rows) {
    assert.deepEqual(row.feature_flags, { community: false, grammar: false });
  }
  const fresh = new PGlite();
  try {
    await applyMigrations(fresh, migrations, sql => fresh.exec(sql));
    await fresh.exec(`BEGIN; ${seed} COMMIT;`);
    assert.ok((await fresh.query("SELECT capabilities->'features'->>'community' AS flag FROM learning.learning_languages")).rows.every(r => r.flag === null || r.flag === 'false'));
  } finally { await fresh.close(); }
  assert.deepEqual(await applyMigrations(db, migrations, sql => db.exec(sql)), []);
});

for (const language of ['en', 'zh']) {
  test(`${language}: partial answers never complete a run, retries never overwrite first score`, () => isolated(async () => {
    const f = fixtures[language], s = await session(f);
    assert.deepEqual(s.exercise_ids, f.exercises.map(e => e.id));
    const first = await answer(s, f.exercises[0], false);
    const partial = (await db.query('SELECT status,completed_at FROM learning.learning_practice_sessions WHERE id=$1', [s.id])).rows[0];
    assert.deepEqual(partial, { status: 'in_progress', completed_at: null });
    assert.equal((await progress(f)).attempt_count, language === 'en' ? 1 : 0);
    if (language === 'zh') assert.equal((await progress(f)).completed_at, null);
    await rejects(() => db.query("UPDATE learning.learning_practice_sessions SET status='completed' WHERE id=$1", [s.id]), /every required exercise/);
    await answer(s, f.exercises[1]);
    const completed = await progress(f);
    assert.ok(completed.completed_at);
    assert.equal(completed.best_correct, 1);
    assert.equal(completed.total_items, 2);
    assert.equal(completed.attempt_count, language === 'en' ? 2 : 1);
    const retry = await answer(s, f.exercises[0], true, first.id);
    await answer(s, f.exercises[0], true, retry.id);
    assert.equal((await progress(f)).best_correct, 1);
    assert.equal((await progress(f)).attempt_count, completed.attempt_count);
    await rejects(() => answer(s, f.exercises[0]), /explicit retries/);
    await rejects(() => db.query('UPDATE learning.learning_practice_answers SET is_correct=true WHERE id=$1', [first.id]), /append-only/);
    await rejects(() => db.query('DELETE FROM learning.learning_practice_answers WHERE id=$1', [first.id]), /append-only/);
    await rejects(() => db.query("UPDATE learning.learning_practice_sessions SET status='in_progress',completed_at=NULL WHERE id=$1", [s.id]), /Closed practice/);
  }));
}

test('snapshots, revisions, enrollment, cross-language links and duplicate requests are enforced', () => isolated(async () => {
  const en = fixtures.en, zh = fixtures.zh;
  await rejects(() => session(en, other.id), /foreign key/);
  await rejects(() => add('learning_practice_sessions', { user_id: learner.id, course_id: en.course.id,
    lesson_id: en.lesson.id, content_version: 2, client_request_id: randomUUID(), payload_hash: hash }), /published lesson revision/);
  const s = await add('learning_practice_sessions', { user_id: learner.id, course_id: en.course.id,
    lesson_id: en.lesson.id, content_version: 1, client_request_id: randomUUID(), payload_hash: hash,
    exercise_ids: [en.exercises[0].id], status: 'completed', completed_at: new Date() });
  assert.equal(s.exercise_ids.length, 2);
  assert.equal(s.status, 'in_progress');
  await rejects(() => session(en), /unique constraint/);
  await rejects(() => db.query('UPDATE learning.learning_practice_sessions SET exercise_ids=$1 WHERE id=$2', [[en.exercises[0].id], s.id]), /immutable/);
  await rejects(() => answer(s, zh.exercises[0]), /practice snapshot/);
  const first = await answer(s, en.exercises[0]);
  await rejects(() => answer(s, en.exercises[1], true, null, first.client_request_id), /unique constraint/);
  await rejects(() => answer(s, en.exercises[0]), /unique constraint/);
  await rejects(() => answer(s, en.exercises[1], true, first.id), /foreign key/);
  const z = await session(zh), zAnswer = await answer(z, zh.exercises[0]);
  await rejects(() => answer(s, en.exercises[0], true, zAnswer.id), /foreign key/);
  await db.query("UPDATE learning.learning_practice_sessions SET status='abandoned' WHERE id=$1", [z.id]);
  await rejects(() => answer(z, zh.exercises[1]), /Closed session/);
}));

test('batch lesson submissions reject partial, duplicate, or foreign questions; full runs still work', () => isolated(async () => {
  const f = fixtures.zh;
  const values = { user_id: learner.id, course_id: f.course.id, lesson_id: f.lesson.id,
    content_version: 1, client_request_id: randomUUID(), payload_hash: hash, result: '{}', correct_items: 1, total_items: 1 };
  await rejects(() => add('learning_attempts', { ...values,
    answers: JSON.stringify([{ exerciseId: f.exercises[0].id, value: 'a' }]) }), /every objective exercise/);
  await rejects(() => add('learning_attempts', { ...values, total_items: 2,
    answers: JSON.stringify([f.exercises[0], f.exercises[0]].map(e => ({ exerciseId: e.id }))) }), /every objective exercise/);
  await rejects(() => add('learning_attempts', { ...values, total_items: 2,
    answers: JSON.stringify(fixtures.en.exercises.map(e => ({ exerciseId: e.id }))) }), /every objective exercise/);
  await add('learning_attempts', { ...values, total_items: 2,
    answers: JSON.stringify(f.exercises.map(e => ({ exerciseId: e.id, value: 'a' }))) });
  assert.equal((await progress(f)).attempt_count, 1);
  assert.equal((await progress(f)).total_items, 2);
}));
