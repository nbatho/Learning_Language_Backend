import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { runWithPool } from '../src/database/pool.js';
import * as service from '../src/modules/vocabulary/vocabulary.service.js';

const migrations = await readMigrations();
let db;
let learner;
let topicId;

// Words as imported before 013: 你好 came from the course import with a spaced key, the rest use CC-CEDICT keys.
const words = [
  ['zh', 'zh:你好', '你好', 'nǐ hǎo', 'ni hao', 'xin chào'],
  ['zh', 'zh:你', '你', 'nǐ', 'ni', 'bạn'],
  ['zh', 'zh:学习', '学习', 'xuéxí', 'xuexi', 'học'],
  ['zh', 'zh:女儿', '女儿', "nǚ'ér", 'nuer', 'con gái'],
  ['en', 'en:ice cream', 'ice cream', '/ˌaɪsˈkɹiːm/', null, 'kem'],
];

before(async () => {
  db = new PGlite();
  const fix = migrations.findIndex(({ name }) => name === '013_zh_pinyin_search_key.sql');
  await applyMigrations(db, migrations.slice(0, fix), (sql) => db.exec(sql));
  await db.exec(`BEGIN; ${await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8')} COMMIT;`);
  const user = async (name) => (await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
  const [author, reviewer] = [await user('Author'), await user('Reviewer')];
  learner = { id: await user('Learner'), roles: [] };
  const { rows: [content] } = await db.query(`INSERT INTO learning.learning_content_imports
    (manifest_key, manifest_hash, source_references, authored_by) VALUES ('vocabulary-test', $1, '[]', $2) RETURNING id`, ['f'.repeat(64), author]);
  const ids = {};
  for (const [languageCode, stableKey, text, pronunciation, key, gloss] of words) {
    const { rows: [lexeme] } = await db.query(`INSERT INTO learning.learning_lexemes (language_code, stable_key, text,
        normalized_text, pronunciation, normalized_pronunciation, pronunciation_type, import_id)
      VALUES ($1, $2, $3, $3, $4, $5, $6, $7) RETURNING id`,
    [languageCode, stableKey, text, pronunciation, key, languageCode === 'zh' ? 'pinyin' : 'ipa', content.id]);
    await db.query(`INSERT INTO learning.learning_meanings (lexeme_id, locale, sense_index, gloss) VALUES ($1, 'vi', 1, $2)`, [lexeme.id, gloss]);
    ids[stableKey] = lexeme.id;
  }
  const { rows: [topic] } = await db.query(`INSERT INTO learning.learning_topics (language_code, slug, title, status, import_id)
    VALUES ('zh', 'greetings', 'Chào hỏi', 'published', $1) RETURNING id`, [content.id]);
  topicId = topic.id;
  for (const [position, stableKey] of [[1, 'zh:你好'], [2, 'zh:学习']]) {
    await db.query(`INSERT INTO learning.learning_topic_lexemes (topic_id, lexeme_id, language_code, position)
      VALUES ($1, $2, 'zh', $3)`, [topicId, ids[stableKey], position]);
  }
  await db.query(`UPDATE learning.learning_content_imports SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [content.id, reviewer]);
  await applyMigrations(db, migrations, (sql) => db.exec(sql));
});
after(async () => { await db?.close(); });

const search = (languageCode, q, query = {}) => runWithPool(db, () =>
  service.searchLexemes({ user: learner, input: { query: { languageCode, q, ...query } } }));
const topicPage = (query = {}) => runWithPool(db, () =>
  service.listTopicLexemes({ user: learner, input: { params: { topicId }, query } }));
const cursorOf = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const texts = async (languageCode, q) => (await search(languageCode, q)).items.map((item) => item.text);

test('migration 013 rewrites only zh pinyin keys that are not in the CC-CEDICT form', async () => {
  const { rows } = await db.query(`SELECT stable_key, normalized_pronunciation AS key FROM learning.learning_lexemes ORDER BY stable_key`);
  assert.deepEqual(Object.fromEntries(rows.map((row) => [row.stable_key, row.key])), {
    'en:ice cream': null, 'zh:你': 'ni', 'zh:你好': 'nihao', 'zh:女儿': 'nuer', 'zh:学习': 'xuexi',
  });
});

test('pinyin matches with tone marks, spaces, tone numbers, apostrophes or ü/v', async () => {
  for (const q of ['nǐ hǎo', 'nǐhǎo', 'ni hao', 'nihao', 'NǏ HǍO', 'ni3 hao3', "ni'hao"]) {
    assert.deepEqual(await texts('zh', q), ['你好'], q);
  }
  for (const q of ['xué xí', 'xuéxí', 'xue xi', 'xue2 xi2']) assert.deepEqual(await texts('zh', q), ['学习'], q);
  for (const q of ["nǚ'ér", 'nüer', 'nü er', 'nv er', 'nuer']) assert.deepEqual(await texts('zh', q), ['女儿'], q);
  assert.deepEqual(await texts('zh', 'nǐ'), ['你', '你好'], 'exact pronunciation ranks before the prefix match');
  // Vietnamese-only marks are not pinyin: the text only matches glosses.
  assert.deepEqual(await texts('zh', 'nị'), []);
  assert.deepEqual(await texts('zh', 'bạn'), ['你']);
});

test('characters, glosses and English search are unchanged; the cursor walks pinyin matches', async () => {
  assert.deepEqual(await texts('zh', '你'), ['你', '你好']);
  assert.deepEqual(await texts('zh', 'xin chào'), ['你好']);
  assert.deepEqual(await texts('zh', 'con gái'), ['女儿']);
  assert.deepEqual(await texts('en', 'ice'), ['ice cream']);
  const first = await search('zh', 'ni', { limit: 1 });
  assert.deepEqual(first.items.map((item) => item.text), ['你']);
  const second = await search('zh', 'ni', { limit: 1, cursor: first.nextCursor });
  assert.deepEqual([second.items.map((item) => item.text), second.nextCursor], [['你好'], null]);
});

test('search text with a NUL character is a validation error, not a database error', async () => {
  for (const [languageCode, q] of [['en', 'ice\0cream'], ['zh', '\0'], ['zh', ' ni\0 ']]) {
    await assert.rejects(search(languageCode, q), (error) => {
      assert.equal(error.status, 422, JSON.stringify(q));
      assert.deepEqual(error.details, [{ field: 'query.q', message: 'Search text must not contain NUL characters' }]);
      return true;
    });
  }
});

test('topic cursor positions beyond int4 are a validation error; the largest one is an empty page', async () => {
  const first = await topicPage({ limit: 1 });
  assert.deepEqual(first.items.map((item) => item.text), ['你好']);
  const second = await topicPage({ limit: 1, cursor: first.nextCursor });
  assert.deepEqual([second.items.map((item) => item.text), second.nextCursor], [['学习'], null]);
  assert.deepEqual(await topicPage({ cursor: cursorOf({ p: 2147483647 }) }), { items: [], nextCursor: null });
  for (const p of [2147483648, 1e20]) {
    await assert.rejects(topicPage({ cursor: cursorOf({ p }) }), (error) => {
      assert.equal(error.status, 422, String(p));
      assert.deepEqual(error.details, [{ field: 'query.cursor', message: 'Invalid cursor' }]);
      return true;
    });
  }
});
