import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { insertTopics, parseTopicDraft } from '../scripts/lib/topic-import.js';
import { createRepository } from '../src/modules/vocabulary/vocabulary.repository.js';

let db, author, reviewer;
const draft = {
  topics: [
    { slug: 'animals', title: ' Động vật ',
      zh: [{ text: '狗', stableKey: 'zh:狗' }, { text: '猫', stableKey: 'zh:猫' }, { text: '狗', stableKey: 'zh:狗' }, { text: '麒麟', stableKey: 'zh:麒麟' }],
      en: [{ text: 'dog', stableKey: 'en:dog' }, { text: 'Cat', stableKey: 'en:cat-old-key' }] },
    // 行 exists only as the course word "zh:行" here, so the CC-CEDICT key falls back to the single text match.
    { slug: 'transport-travel', title: 'Giao thông', zh: [{ text: '行', stableKey: 'zh:行|xing2' }], en: [] },
  ],
};

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  await db.exec(`BEGIN; ${await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8')} COMMIT;`);
  [author, reviewer] = (await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ('author'), ('reviewer') RETURNING id`)).rows;
  const { rows: [words] } = await db.query(`INSERT INTO learning.learning_content_imports (manifest_key, manifest_hash, source_references, authored_by, status, reviewed_by, reviewed_at)
    VALUES ('words', $1, '[]', $2, 'approved', $3, now()) RETURNING id`, ['b'.repeat(64), author.id, reviewer.id]);
  for (const [language, key, text] of [['zh', 'zh:狗', '狗'], ['zh', 'zh:猫', '猫'], ['zh', 'zh:行', '行'], ['en', 'en:dog', 'dog'], ['en', 'en:cat', 'cat']]) {
    await db.query(`INSERT INTO learning.learning_lexemes (language_code, stable_key, text, normalized_text, import_id) VALUES ($1, $2, $3, $3, $4)`,
      [language, key, text, words.id]);
  }
});
after(async () => { await db?.close(); });

test('draft parser rejects duplicate slugs and missing word lists', () => {
  assert.throws(() => parseTopicDraft(JSON.stringify({ topics: [{ slug: 'a', title: 'A', zh: [], en: [] }, { slug: 'a', title: 'B', zh: [], en: [] }] })), /duplicate/);
  assert.throws(() => parseTopicDraft(JSON.stringify({ topics: [{ slug: 'a', title: 'A', zh: [] }] })), /en word list/);
  assert.throws(() => parseTopicDraft(JSON.stringify({ topics: [{ slug: 'Bad Slug', title: 'A', zh: [], en: [] }] })), /slug/);
});

test('topics link existing lexemes in order, report unknown words and appear only after approval', async () => {
  const { rows: [contentImport] } = await db.query(`INSERT INTO learning.learning_content_imports (manifest_key, manifest_hash, source_references, authored_by)
    VALUES ('vocabulary-topics', $1, '[]', $2) RETURNING id`, ['c'.repeat(64), author.id]);
  const result = await insertTopics(db, { importId: contentImport.id, draft: parseTopicDraft(JSON.stringify(draft)) });
  assert.deepEqual(result, { topics: 3, links: 5, unresolvedWords: 1, unresolved: ['zh/animals: 麒麟'], emptyTopics: ['en/transport-travel'] });

  const repository = createRepository(db);
  assert.deepEqual(await repository.listTopics({ languageCode: 'zh' }), [], 'draft import stays hidden');
  await db.query(`UPDATE learning.learning_content_imports SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [contentImport.id, reviewer.id]);
  const zhTopics = await repository.listTopics({ languageCode: 'zh' });
  assert.deepEqual(zhTopics.map((topic) => topic.title), ['Giao thông', 'Động vật']);
  const animals = zhTopics.find((topic) => topic.title === 'Động vật');
  const page = await repository.listTopicLexemes({ topicId: animals.id, limit: 10, locale: 'vi' });
  assert.deepEqual(page.items.map((item) => item.text), ['狗', '猫']);
  const [enAnimals] = await repository.listTopics({ languageCode: 'en' });
  assert.deepEqual((await repository.listTopicLexemes({ topicId: enAnimals.id, limit: 10, locale: 'vi' })).items.map((item) => item.text), ['dog', 'cat']);

  await assert.rejects(insertTopics(db, { importId: contentImport.id, draft: parseTopicDraft(JSON.stringify(draft)) }), /already exist/);
});
