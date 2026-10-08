import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { isFeatureEnabled } from '../src/modules/features/feature-catalog.js';

test('009 removes populated community tables and flags while preserving users, auth, notifications and audit', async () => {
  const db = new PGlite();
  try {
    const migrations = await readMigrations();
    await applyMigrations(db, migrations.slice(0, 8), sql => db.exec(sql));
    const seed = await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8');
    await db.exec(`BEGIN; ${seed} COMMIT;`);
    await db.exec(`UPDATE learning.learning_languages
      SET capabilities=jsonb_set(capabilities,'{features,community}','true');`);
    const add = async (table, values) => {
      const columns = Object.keys(values);
      return (await db.query(`INSERT INTO learning.${table} (${columns.join(',')})
        VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, Object.values(values))).rows[0];
    };
    const user = await add('learning_users', { display_name: 'Retained learner', email: 'learner@example.invalid' });
    const credentials = await add('learning_local_credentials', { user_id: user.id, password_hash: 'fixture' });
    const curriculum = await add('learning_curriculum_versions', { language_code: 'en', framework_code: 'supplementary',
      edition: 'remove-community', source_url: 'https://example.invalid', retrieved_on: '2026-10-03', source_hash: 'a'.repeat(64) });
    const course = await add('learning_courses', { curriculum_id: curriculum.id, language_code: 'en',
      slug: 'retained-course', title: 'Retained course', feature_flags: '{"community":true,"grammar":false}' });
    const group = await add('learning_community_groups', { language_code: 'en', title: 'Removed group', rules: 'Rules' });
    await add('learning_community_memberships', { group_id: group.id, user_id: user.id });
    const post = await add('learning_community_posts', { group_id: group.id, author_id: user.id, body: 'Removed post' });
    const comment = await add('learning_community_comments', { group_id: group.id, post_id: post.id, author_id: user.id, body: 'Removed comment' });
    await add('learning_community_reports', { group_id: group.id, comment_id: comment.id, reporter_id: user.id, reason: 'Removed report' });
    const audit = await add('learning_audit_events', { actor_id: user.id, action: 'moderation.hide', entity_type: 'community_report', entity_id: post.id });
    const before = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='learning' ORDER BY tablename")).rows.map(r => r.tablename);
    assert.deepEqual(await applyMigrations(db, migrations.slice(0, 9), sql => db.exec(sql)), ['009_remove_community.sql']);
    const after = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='learning' ORDER BY tablename")).rows.map(r => r.tablename);
    assert.deepEqual(after, before.filter(name => !name.startsWith('learning_community_')));
    assert.equal(after.length, 54); // 53 application tables plus migration history.
    assert.deepEqual((await db.query('SELECT * FROM learning.learning_users WHERE id=$1', [user.id])).rows[0], user);
    assert.deepEqual((await db.query('SELECT * FROM learning.learning_local_credentials WHERE user_id=$1', [user.id])).rows[0], credentials);
    assert.deepEqual((await db.query('SELECT * FROM learning.learning_audit_events WHERE id=$1', [audit.id])).rows[0], audit);
    assert.deepEqual((await db.query('SELECT feature_flags FROM learning.learning_courses WHERE id=$1', [course.id])).rows[0].feature_flags, { grammar: false });
    await db.exec(`BEGIN; ${seed} ${seed} COMMIT;`);
    for (const { capabilities } of (await db.query('SELECT capabilities FROM learning.learning_languages')).rows) {
      assert.equal(Object.hasOwn(capabilities.features, 'community'), false);
      assert.equal(isFeatureEnabled('community', capabilities, { community: true }), false);
      assert.equal(isFeatureEnabled('writing', capabilities), true);
    }
    assert.deepEqual(await applyMigrations(db, migrations.slice(0, 9), sql => db.exec(sql)), []);
  } finally {
    await db.close();
  }
});
