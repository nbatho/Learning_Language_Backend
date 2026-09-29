import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

const hash = 'b'.repeat(64);

test('006 converts a populated 65-table database to 51 tables without losing core content', async () => {
  const db = new PGlite();
  async function add(table, values) {
    const columns = Object.keys(values);
    const { rows } = await db.query(`INSERT INTO learning.${table} (${columns.join(',')})
      VALUES (${columns.map((_, index) => `$${index + 1}`).join(',')}) RETURNING *`, Object.values(values));
    return rows[0];
  }
  try {
    // This regression specifically verifies the historical 001-006 upgrade.
    const migrations = (await readMigrations()).slice(0, 6);
    await applyMigrations(db, migrations.slice(0, 5), (sql) => db.exec(sql));
    const author = await add('learning_users', { display_name: 'Author' });
    const reviewer = await add('learning_users', { display_name: 'Reviewer' });
    await add('learning_languages', { code: 'en', name: 'English' });
    await add('learning_languages', { code: 'zh', name: 'Chinese' });
    await add('learning_features', { code: 'grammar', name: 'Grammar' });
    await add('learning_language_features', { language_code: 'en', feature_code: 'grammar', enabled: true });
    const imported = await add('learning_content_imports', { manifest_key: 'upgrade-test', manifest_hash: hash,
      source_references: '[]', authored_by: author.id, reviewed_by: reviewer.id, reviewed_at: new Date(), status: 'approved' });
    const curriculum = await add('learning_curriculum_versions', { language_code: 'en', framework_code: 'supplementary',
      edition: 'upgrade-test', source_url: 'https://example.invalid/upgrade', retrieved_on: '2026-09-23', source_hash: hash });
    const course = await add('learning_courses', { curriculum_id: curriculum.id, language_code: 'en', slug: 'upgrade-test', title: 'Upgrade' });
    await add('learning_course_features', { course_id: course.id, language_code: 'en', feature_code: 'grammar', enabled: false });
    const unit = await add('learning_units', { course_id: course.id, title: 'Unit', position: 1 });
    const lesson = await add('learning_lessons', { unit_id: unit.id, course_id: course.id, language_code: 'en',
      stable_key: 'unit-1', revision: 1, title: 'Lesson', skill: 'reading', position: 1, estimated_minutes: 10, import_id: imported.id });
    const stimulus = await add('learning_stimuli', { lesson_id: lesson.id, type: 'text', text: 'Read this' });
    const exercise = await add('learning_exercises', { lesson_id: lesson.id, course_id: course.id, language_code: 'en',
      stimulus_id: stimulus.id, type: 'multiple_choice', skill: 'reading', difficulty: 'basic', prompt: 'Choose A',
      estimated_minutes: 1, position: 1 });
    await add('learning_exercise_keys', { exercise_id: exercise.id, grading: '{"answer":"A"}', explanation: 'A is correct' });
    await db.query("UPDATE learning.learning_lessons SET status='published',published_at=now() WHERE id=$1", [lesson.id]);
    const lexeme = await add('learning_lexemes', { language_code: 'en', stable_key: 'word-1', text: 'hello',
      normalized_text: 'hello', import_id: imported.id });
    const example = await add('learning_examples', { lexeme_id: lexeme.id, text: 'Hello there', translation: 'Xin chào' });
    const grammar = await add('learning_grammar_points', { language_code: 'en', stable_key: 'g1', title: 'Grammar',
      difficulty: 'basic', explanation: 'Explanation', import_id: imported.id });
    await add('learning_exercise_grammar', { exercise_id: exercise.id, grammar_point_id: grammar.id, language_code: 'en' });
    await add('learning_enrollments', { user_id: author.id, course_id: course.id });
    const attempt = await add('learning_attempts', { user_id: author.id, course_id: course.id, lesson_id: lesson.id,
      content_version: 1, client_request_id: randomUUID(), payload_hash: hash,
      answers: '[]', result: '{}', correct_items: 1, total_items: 1 });
    await add('learning_lesson_progress', { user_id: author.id, course_id: course.id, lesson_id: lesson.id,
      attempt_count: 1, best_correct: 1, total_items: 1, completed_at: attempt.submitted_at });
    const plan = await add('learning_study_plans', { user_id: author.id, course_id: course.id,
      goal: '{}', target_date: '2026-12-31', assessment_cycle: 'weekly' });
    await add('learning_plan_availability', { plan_id: plan.id, weekday: 1, start_time: '08:00', end_time: '09:00' });
    await add('learning_notification_preferences', { user_id: author.id, enabled_types: ['study_reminder'],
      quiet_start: '21:00', quiet_end: '06:00', timezone: 'Asia/Ho_Chi_Minh' });
    const topic = await add('learning_topics', { language_code: 'en', slug: 'test-topic', title: 'Test', import_id: imported.id });
    const session = await add('learning_game_sessions', { user_id: author.id, course_id: course.id, language_code: 'en',
      topic_id: topic.id, mode: 'quick_quiz', client_request_id: randomUUID(), question_snapshot: '[]',
      expires_at: new Date(Date.now() + 60000) });
    await add('learning_game_answers', { session_id: session.id, question_id: 'q1', selected_id: 'a', correct: true });
    const group = await add('learning_community_groups', { language_code: 'en', title: 'Group', rules: 'Rules' });
    await add('learning_community_memberships', { group_id: group.id, user_id: author.id });
    await add('learning_community_memberships', { group_id: group.id, user_id: reviewer.id, role: 'moderator' });
    const post = await add('learning_community_posts', { group_id: group.id, author_id: author.id, body: 'Test post' });
    const report = await add('learning_community_reports', { group_id: group.id, reporter_id: author.id,
      post_id: post.id, reason: 'Report reason' });
    const moderation = await add('learning_moderation_actions', { report_id: report.id, group_id: group.id,
      moderator_id: reviewer.id, action: 'hide', reason: 'Moderator reason' });

    // Any real handwriting data blocks removal and rolls back the entire migration.
    const character = await add('learning_characters', { character: '中', stroke_data: '{}', import_id: imported.id });
    await assert.rejects(applyMigrations(db, migrations, (sql) => db.exec(sql)), /Handwriting data exists/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM learning.schema_migrations')).rows[0].n, 5);
    await db.query('DELETE FROM learning.learning_characters WHERE id=$1', [character.id]);

    assert.deepEqual(await applyMigrations(db, migrations, (sql) => db.exec(sql)), [migrations[5].name]);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='learning' AND tablename LIKE 'learning_%'")).rows[0].n, 51);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM learning.schema_migrations')).rows[0].n, 6);
    assert.equal((await db.query('SELECT capabilities->\'features\'->>\'grammar\' AS value FROM learning.learning_languages WHERE code=\'en\'')).rows[0].value, 'true');
    assert.equal((await db.query('SELECT feature_flags->>\'grammar\' AS value FROM learning.learning_courses WHERE id=$1', [course.id])).rows[0].value, 'false');
    const lessonAfter = (await db.query('SELECT content FROM learning.learning_lessons WHERE id=$1', [lesson.id])).rows[0];
    assert.equal(lessonAfter.content.stimuli[0].id, stimulus.id);
    assert.equal((await db.query('SELECT attributes FROM learning.learning_lexemes WHERE id=$1', [lexeme.id])).rows[0].attributes.examples[0].id, example.id);
    assert.equal((await db.query('SELECT grammar_point_id FROM learning.learning_exercises WHERE id=$1', [exercise.id])).rows[0].grammar_point_id, grammar.id);
    assert.equal((await db.query('SELECT availability FROM learning.learning_study_plans WHERE id=$1', [plan.id])).rows[0].availability[0].weekday, 1);
    assert.deepEqual((await db.query('SELECT notification_preferences FROM learning.learning_users WHERE id=$1', [author.id])).rows[0].notification_preferences.enabledTypes, ['study_reminder']);
    assert.equal((await db.query('SELECT answers FROM learning.learning_game_sessions WHERE id=$1', [session.id])).rows[0].answers[0].questionId, 'q1');
    assert.equal((await db.query('SELECT attempt_count FROM learning.learning_lesson_progress WHERE user_id=$1 AND lesson_id=$2', [author.id, lesson.id])).rows[0].attempt_count, 1);
    assert.equal((await db.query('SELECT entity_id, metadata FROM learning.learning_audit_events WHERE id=$1', [moderation.id])).rows[0].entity_id, report.id);
    assert.equal((await db.query('SELECT stimulus_id FROM learning.learning_exercises WHERE id=$1', [exercise.id])).rows[0].stimulus_id, stimulus.id);
    await assert.rejects(db.query('UPDATE learning.learning_exercises SET stimulus_id=$1 WHERE id=$2', [stimulus.id, exercise.id]), /published lesson/);
    const seed = await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8');
    await db.exec(`BEGIN; ${seed} ${seed} COMMIT;`);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM learning.learning_languages')).rows[0].n, 2);
  } finally {
    await db.close();
  }
});
