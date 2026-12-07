import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { FEATURE_CODES, isFeatureEnabled } from '../src/modules/features/feature-catalog.js';

let db;
let migrations;
let fixture;
const hash = 'a'.repeat(64);
async function insert(table, values) {
  const keys = Object.keys(values);
  const result = await db.query(`INSERT INTO learning.${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, Object.values(values));
  return result.rows[0];
}
async function rejectsSql(sql, params, code) {
  await db.query('SAVEPOINT rejected_statement');
  await assert.rejects(db.query(sql, params), (error) => !code || error.code === code);
  await db.query('ROLLBACK TO SAVEPOINT rejected_statement');
}
async function isolated(work) {
  await db.query('BEGIN');
  try { await work(); } finally { await db.query('ROLLBACK'); }
}

before(async () => {
  db = new PGlite();
  migrations = await readMigrations();
  await applyMigrations(db, migrations, (sql) => db.exec(sql));
  const seed = await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8');
  await db.exec(`BEGIN; ${seed} ${seed} COMMIT;`);
  const author = await insert('learning_users', { display_name: 'Test author' });
  const reviewer = await insert('learning_users', { display_name: 'Test reviewer' });
  const other = await insert('learning_users', { display_name: 'Other learner' });
  const content = await insert('learning_content_imports', { manifest_key: 'test-only', manifest_hash: hash,
    source_references: '[]', authored_by: author.id, reviewed_by: reviewer.id, reviewed_at: new Date(), status: 'approved' });
  async function catalog(language) {
    const curriculum = await insert('learning_curriculum_versions', { language_code: language,
      framework_code: 'supplementary', edition: 'test', source_url: 'https://example.invalid/test-only', retrieved_on: '2026-09-23', source_hash: hash });
    const course = await insert('learning_courses', { curriculum_id: curriculum.id, language_code: language, slug: `test-${language}`, title: 'Fixture' });
    const unit = await insert('learning_units', { course_id: course.id, title: 'Fixture', position: 1 });
    const lesson = await insert('learning_lessons', { unit_id: unit.id, course_id: course.id, language_code: language,
      stable_key: 'test', revision: 1, title: 'Fixture', skill: 'reading', position: 1, estimated_minutes: 10, import_id: content.id });
    const exercise = await insert('learning_exercises', { lesson_id: lesson.id, course_id: course.id, language_code: language,
      type: 'multiple_choice', skill: 'reading', difficulty: 'basic', prompt: 'Test', estimated_minutes: 1, position: 1 });
    await insert('learning_exercise_keys', { exercise_id: exercise.id, grading: '{"answer":"a"}', explanation: 'Fixture' });
    const lexeme = await insert('learning_lexemes', { language_code: language, stable_key: 'word', text: 'test', normalized_text: 'test', import_id: content.id });
    await insert('learning_enrollments', { user_id: author.id, course_id: course.id });
    return { course, unit, lesson, exercise, lexeme };
  }
  fixture = { author, reviewer, other, content, zh: await catalog('zh'), en: await catalog('en') };
});
after(async () => { await db?.close(); });

test('all migrations apply, seed is idempotent, applied migrations are unchanged', async () => {
  assert.deepEqual(await applyMigrations(db, migrations, (sql) => db.exec(sql)), []);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_languages')).rows[0].count, 2);
  await assert.rejects(applyMigrations(db, [{ ...migrations[0], checksum: 'changed' }, ...migrations.slice(1)], (sql) => db.exec(sql)), /changed/);
  await assert.rejects(applyMigrations(db, [...migrations, { name: '008_broken.sql', checksum: hash,
    sql: 'CREATE TABLE learning.should_rollback(id int); SELECT missing_column;' }], (sql) => db.exec(sql)));
  assert.equal((await db.query("SELECT to_regclass('learning.should_rollback') AS name")).rows[0].name, null);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.schema_migrations')).rows[0].count, migrations.length);
});

test('feature catalog matches seeded language capabilities and course overrides', async () => {
  const { rows } = await db.query("SELECT capabilities FROM learning.learning_languages WHERE code='en'");
  const capabilities = rows[0].capabilities;
  assert.equal(Object.hasOwn(capabilities.features, 'community'), false);
  assert.deepEqual(Object.keys(capabilities.features).sort(), [...FEATURE_CODES].sort());
  assert.equal(isFeatureEnabled('community', { features: { community: true } }, { community: true }), false);
  assert.equal(isFeatureEnabled('grammar', capabilities), true);
  assert.equal(isFeatureEnabled('grammar', capabilities, { grammar: false }), false);
  assert.equal(isFeatureEnabled('unknown', capabilities), false);
  assert.equal(isFeatureEnabled('handwriting', capabilities), false);
});

test('catalog rejects cross-language words, embedded stimuli from another lesson, and cross-course pointers', () => isolated(async () => {
  const { author, zh, en } = fixture;
  await rejectsSql('INSERT INTO learning.learning_lesson_lexemes VALUES ($1,$2,$3,1)', [zh.lesson.id, en.lexeme.id, 'zh'], '23503');
  await rejectsSql('UPDATE learning.learning_enrollments SET last_lesson_id=$1 WHERE user_id=$2 AND course_id=$3', [en.lesson.id, author.id, zh.course.id], '23503');
  const stimulusId = randomUUID();
  await db.query("UPDATE learning.learning_lessons SET content=jsonb_build_object('stimuli',jsonb_build_array(jsonb_build_object('id',$1::text,'type','text','text','Fixture'))) WHERE id=$2", [stimulusId, en.lesson.id]);
  await rejectsSql('UPDATE learning.learning_exercises SET stimulus_id=$1 WHERE id=$2', [stimulusId, zh.exercise.id], 'P0001');
  await db.query('UPDATE learning.learning_exercises SET stimulus_id=$1 WHERE id=$2', [stimulusId, en.exercise.id]);
  await rejectsSql("UPDATE learning.learning_lessons SET content='{}',status='published',published_at=now() WHERE id=$1", [en.lesson.id], 'P0001');
  const grammar = await insert('learning_grammar_points', { language_code: 'zh', stable_key: 'test', title: 'Test grammar',
    difficulty: 'basic', explanation: 'Test', import_id: fixture.content.id });
  await rejectsSql('UPDATE learning.learning_exercises SET grammar_point_id=$1 WHERE id=$2', [grammar.id, en.exercise.id], '23503');
}));

test('attempt enforces owner enrollment, exact revision and request uniqueness', () => isolated(async () => {
  const { author, other, zh } = fixture;
  const data = { user_id: author.id, course_id: zh.course.id, lesson_id: zh.lesson.id,
    content_version: 1, client_request_id: randomUUID(), payload_hash: hash,
    answers: JSON.stringify([{ exerciseId: zh.exercise.id, value: 'a' }]), result: '{}', correct_items: 1, total_items: 1 };
  const attempt = await insert('learning_attempts', data);
  const progress = (await db.query('SELECT attempt_count,best_correct FROM learning.learning_lesson_progress WHERE user_id=$1 AND lesson_id=$2', [author.id, zh.lesson.id])).rows[0];
  assert.equal(progress.attempt_count, 1);
  assert.equal(progress.best_correct, 1);
  await rejectsSql('UPDATE learning.learning_attempts SET user_id=$1 WHERE id=$2', [other.id, attempt.id], '23503');
  await rejectsSql('UPDATE learning.learning_attempts SET content_version=2 WHERE id=$1', [attempt.id], '23503');
  await rejectsSql(`INSERT INTO learning.learning_attempts SELECT $1, user_id, course_id, lesson_id, content_version,
    kind, client_request_id, payload_hash, answers, result, correct_items, total_items, submitted_at
    FROM learning.learning_attempts WHERE id=$2`, [randomUUID(), attempt.id], '23505');
}));

test('SRS enforces one card per lexeme, event ownership, version uniqueness and range', () => isolated(async () => {
  const { author, other, zh } = fixture;
  const card = await insert('learning_review_cards', { user_id: author.id, lexeme_id: zh.lexeme.id, language_code: 'zh' });
  assert.equal(Number(card.ease_factor), 2.5);
  await rejectsSql('INSERT INTO learning.learning_review_cards(user_id,lexeme_id,language_code) VALUES ($1,$2,$3)', [author.id, zh.lexeme.id, 'zh'], '23505');
  await rejectsSql('UPDATE learning.learning_review_cards SET ease_factor=1 WHERE id=$1', [card.id], '23514');
  const event = await insert('learning_review_events', { card_id: card.id, user_id: author.id, client_request_id: randomUUID(),
    payload_hash: hash, card_version: 1, quality: 'good', result: '{}' });
  await rejectsSql('UPDATE learning.learning_review_events SET user_id=$1 WHERE id=$2', [other.id, event.id], '23503');
  await rejectsSql(`INSERT INTO learning.learning_review_events(card_id,user_id,client_request_id,payload_hash,card_version,quality,result)
    VALUES ($1,$2,$3,$4,1,'good','{}')`, [card.id, author.id, randomUUID(), hash], '23505');
  await db.query('DELETE FROM learning.learning_review_cards WHERE id=$1', [card.id]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM learning.learning_review_events WHERE id=$1', [event.id])).rows[0].n, 0);
}));

test('published lesson and nested keys are immutable, including after archiving', () => isolated(async () => {
  const { zh } = fixture;
  await db.query("UPDATE learning.learning_lessons SET status='published',published_at=now() WHERE id=$1", [zh.lesson.id]);
  await rejectsSql("UPDATE learning.learning_exercise_keys SET grading='{}' WHERE exercise_id=$1", [zh.exercise.id], 'P0001');
  await rejectsSql("UPDATE learning.learning_lessons SET title='changed' WHERE id=$1", [zh.lesson.id], 'P0001');
  await db.query("UPDATE learning.learning_lessons SET status='archived' WHERE id=$1", [zh.lesson.id]);
  await rejectsSql('DELETE FROM learning.learning_exercises WHERE id=$1', [zh.exercise.id], 'P0001');
  await rejectsSql("UPDATE learning.learning_lessons SET status='draft',published_at=NULL WHERE id=$1", [zh.lesson.id], 'P0001');
}));

async function assessmentFixture() {
  const { author, reviewer, content, en } = fixture;
  const assessment = await insert('learning_assessments', { course_id: en.course.id, unit_id: en.unit.id,
    stable_key: 'final', revision: 1, kind: 'module_final', blueprint_key: 'test', blueprint_version: 1, blueprint: '{}',
    title: 'Test final', duration_minutes: 40, import_id: content.id });
  const sections = [];
  for (const [index, skill] of ['listening', 'reading', 'writing', 'speaking'].entries()) {
    const rubric = ['writing','speaking'].includes(skill) ? await insert('learning_rubrics', { stable_key: skill, version: 1, skill,
      criteria: JSON.stringify(['task', 'clarity', 'vocabulary', 'grammar'].map((title) => ({ id: randomUUID(), title }))),
      import_id: content.id }) : null;
    const lesson = await insert('learning_lessons', { unit_id: en.unit.id, course_id: en.course.id, language_code: 'en',
      stable_key: `bank-${skill}`, revision: 1, title: 'Test bank', skill, purpose: 'assessment_bank', position: index + 10, estimated_minutes: 10, import_id: content.id });
    const exercise = await insert('learning_exercises', { lesson_id: lesson.id, course_id: en.course.id, language_code: 'en',
      type: rubric ? skill : 'multiple_choice', skill, difficulty: 'basic', prompt: 'Test', estimated_minutes: 10, position: 1 });
    if (!rubric) await insert('learning_exercise_keys', { exercise_id: exercise.id, grading: '{"answer":"a"}', explanation: 'Fixture' });
    await db.query("UPDATE learning.learning_lessons SET status='published',published_at=now() WHERE id=$1", [lesson.id]);
    const section = await insert('learning_assessment_sections', { assessment_id: assessment.id, course_id: en.course.id,
      skill, rubric_id: rubric?.id ?? null, duration_minutes: 10, position: index + 1 });
    const item = await insert('learning_assessment_items', { section_id: section.id, assessment_id: assessment.id, course_id: en.course.id,
      exercise_id: exercise.id, points: 1, position: 1 });
    sections.push({ section, item, rubric });
    if (index === 0) await rejectsSql("UPDATE learning.learning_assessments SET status='published',published_at=now() WHERE id=$1", [assessment.id], 'P0001');
  }
  await db.query("UPDATE learning.learning_assessments SET status='published',published_at=now() WHERE id=$1", [assessment.id]);
  const assignment = await insert('learning_assessment_assignments', { assessment_id: assessment.id, user_id: author.id, course_id: en.course.id,
    occurrence_key: 'final-test', opens_at: new Date(Date.now() - 10000), due_at: new Date(Date.now() + 3600000) });
  const attempt = await insert('learning_assessment_attempts', { assignment_id: assignment.id, user_id: author.id, assessment_id: assessment.id,
    course_id: en.course.id, attempt_no: 1, client_request_id: randomUUID(), expires_at: new Date(Date.now() + 2400000) });
  const response = await insert('learning_assessment_responses', { attempt_id: attempt.id, assessment_id: assessment.id,
    user_id: author.id, item_id: sections[2].item.id, answer: '{"text":"Test essay"}' });
  const review = await insert('learning_review_assignments', { attempt_id: attempt.id, assessment_id: assessment.id, section_id: sections[2].section.id,
    course_id: en.course.id, reviewer_id: reviewer.id, assigned_by: author.id });
  return { assessment, assignment, attempt, response, sections, review };
}

test('four-skill publication, response freeze, assigned rubric and immutable score history', () => isolated(async () => {
  const { attempt, response, review, sections, assessment } = await assessmentFixture();
  await rejectsSql('UPDATE learning.learning_assessment_items SET points=2 WHERE assessment_id=$1', [assessment.id], 'P0001');
  await db.query("UPDATE learning.learning_assessment_attempts SET status='pending_review',submitted_at=now() WHERE id=$1", [attempt.id]);
  await rejectsSql("UPDATE learning.learning_assessment_responses SET answer='{}' WHERE id=$1", [response.id], 'P0001');
  await rejectsSql("UPDATE learning.learning_assessment_attempts SET total_score=0 WHERE id=$1", [attempt.id], '23514');
  const score = await insert('learning_rubric_scores', { response_id: response.id, attempt_id: attempt.id,
    review_assignment_id: review.id, reviewer_id: fixture.reviewer.id, rubric_id: sections[2].rubric.id,
    criteria: '[3,3,3,3]', score: 60, version: 1, change_reason: 'Initial grading' });
  await rejectsSql('UPDATE learning.learning_rubric_scores SET score=90 WHERE id=$1', [score.id], 'P0001');
  await rejectsSql(`INSERT INTO learning.learning_rubric_scores(response_id,attempt_id,review_assignment_id,reviewer_id,rubric_id,criteria,score,version,change_reason)
    VALUES ($1,$2,$3,$4,$5,'[3,3,3,3]',99,2,'wrong score')`, [response.id, attempt.id, review.id, fixture.reviewer.id, sections[2].rubric.id], 'P0001');
  await rejectsSql(`INSERT INTO learning.learning_rubric_scores(response_id,attempt_id,review_assignment_id,reviewer_id,rubric_id,criteria,score,version,change_reason)
    VALUES ($1,$2,$3,$4,$5,'[3,3,3,3]',60,2,'wrong rubric')`, [response.id, attempt.id, review.id, fixture.reviewer.id, sections[3].rubric.id], 'P0001');
  // A rubric with no criterion ID, or with the same one twice, could never be scored through the API.
  let guard = 0;
  const rubricOf = (criteria) => ['INSERT INTO learning.learning_rubrics(stable_key,version,skill,criteria,import_id) VALUES ($1,1,$2,$3,$4)',
    [`guard-${(guard += 1)}`, 'writing', JSON.stringify(criteria), fixture.content.id]];
  await rejectsSql(...rubricOf(['task', 'clarity', 'vocabulary', 'grammar']), 'P0001');
  await rejectsSql(...rubricOf([{ title: 'Nội dung' }, { title: 'Mạch lạc' }, { title: 'Từ vựng' }, { title: 'Ngữ pháp' }]), 'P0001');
  const twice = randomUUID();
  await rejectsSql(...rubricOf([twice, twice, randomUUID(), randomUUID()]), 'P0001');
  await db.query(...rubricOf([randomUUID(), randomUUID(), randomUUID(), randomUUID()]));
  // The ID the guard and the migration 023 backfill read: both shapes count, anything else needs one.
  const id = randomUUID();
  const ids = await db.query('SELECT learning.learning_criterion_id($1::jsonb) AS id', [JSON.stringify(id)]);
  const objectIds = await db.query('SELECT learning.learning_criterion_id($1::jsonb) AS id', [JSON.stringify({ id, title: 'Nội dung' })]);
  const noIds = await db.query('SELECT learning.learning_criterion_id($1::jsonb) AS id', [JSON.stringify('task')]);
  assert.deepEqual([ids.rows[0].id, objectIds.rows[0].id, noIds.rows[0].id], [id, id, null]);
}));

test('planner, sessions and notification delivery enforce owner and unique active state', () => isolated(async () => {
  const { author, other, en } = fixture;
  const values = { user_id: author.id, course_id: en.course.id, goal: '{}', target_date: '2026-12-31', assessment_cycle: 'weekly', status: 'active', confirmed_at: new Date() };
  const plan = await insert('learning_study_plans', values);
  await rejectsSql(`INSERT INTO learning.learning_study_plans(user_id,course_id,goal,target_date,assessment_cycle,status,confirmed_at)
    VALUES ($1,$2,'{}','2026-12-31','weekly','active',now())`, [author.id, en.course.id], '23505');
  const task = await insert('learning_plan_tasks', { plan_id: plan.id, user_id: author.id, course_id: en.course.id,
    kind: 'lesson', lesson_id: en.lesson.id, scheduled_at: new Date(), due_at: new Date(Date.now() + 3600000), estimated_minutes: 10 });
  const event = await insert('learning_notification_events', { user_id: author.id, task_id: task.id, type: 'study_reminder', schedule_version: 1,
    event_key: `${author.id}/${task.id}/study_reminder/1`, scheduled_at: new Date(), expires_at: new Date(Date.now() + 3600000), next_attempt_at: new Date() });
  const device = await insert('learning_device_tokens', { user_id: other.id, installation_id: randomUUID(), token: 'test-only-token' });
  await rejectsSql('INSERT INTO learning.learning_notification_deliveries(event_id,device_id,user_id) VALUES ($1,$2,$3)', [event.id, device.id, author.id], '23503');
  await insert('learning_study_sessions', { user_id: author.id, course_id: en.course.id, resource_kind: 'review' });
  await rejectsSql("INSERT INTO learning.learning_study_sessions(user_id,course_id,resource_kind) VALUES ($1,$2,'review')", [author.id, en.course.id], '23505');
}));

test('final score requires every section and agrees with the four-skill average', () => isolated(async () => {
  const { attempt, assessment, sections } = await assessmentFixture();
  await db.query('SET CONSTRAINTS ALL IMMEDIATE');
  const finalize = `UPDATE learning.learning_assessment_attempts SET status='graded',submitted_at=now(),
    total_score=$2,passed=true,final_graded_at=now(),purge_after=now()+interval '90 days' WHERE id=$1`;
  await rejectsSql(finalize, [attempt.id, 75], 'P0001');
  for (const { section } of sections) {
    await insert('learning_assessment_section_results', { attempt_id: attempt.id, assessment_id: assessment.id,
      section_id: section.id, course_id: fixture.en.course.id, score: 75, status: 'graded' });
  }
  await rejectsSql(finalize, [attempt.id, 90], 'P0001');
  await db.query(finalize, [attempt.id, 75]);
  await rejectsSql('DELETE FROM learning.learning_assessment_section_results WHERE attempt_id=$1', [attempt.id], 'P0001');
}));

test('media retention and private schema access', () => isolated(async () => {
  await rejectsSql(`INSERT INTO learning.learning_media_objects(owner_id,purpose,storage_key,content_type,size_bytes,consented_at,expires_at)
    VALUES ($1,'pronunciation','test','audio/mp4',1,now(),now()+interval '25 hours')`, [fixture.author.id], '23514');
  await db.exec('CREATE ROLE database_test_anon; SET LOCAL ROLE database_test_anon;');
  await rejectsSql('SELECT * FROM learning.learning_users', [], '42501');
  await db.query('RESET ROLE');
}));
