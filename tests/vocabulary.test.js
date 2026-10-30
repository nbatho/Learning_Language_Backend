import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { runWithPool } from '../src/database/pool.js';
import * as service from '../src/modules/vocabulary/vocabulary.service.js';
import * as repository from '../src/modules/vocabulary/vocabulary.repository.js';

const migrations = await readMigrations();
let db;
let learner;
let outsider;
let topicId;
let lessons;

// Words as imported before 013: 你好 came from the course import with a spaced key, the rest use CC-CEDICT keys.
const words = [
  ['zh', 'zh:你好', '你好', 'nǐ hǎo', 'ni hao', 'xin chào'],
  ['zh', 'zh:你', '你', 'nǐ', 'ni', 'bạn'],
  ['zh', 'zh:学习', '学习', 'xuéxí', 'xuexi', 'học'],
  ['zh', 'zh:女儿', '女儿', "nǚ'ér", 'nuer', 'con gái'],
  ['en', 'en:ice cream', 'ice cream', '/ˌaɪsˈkɹiːm/', null, 'kem'],
  ['en', "en:don't", "don't", null, null, 'không'],
  ['en', "en:don't know", "don't know", null, null, 'không biết'],
];

before(async () => {
  db = new PGlite();
  const fix = migrations.findIndex(({ name }) => name === '013_zh_pinyin_search_key.sql');
  await applyMigrations(db, migrations.slice(0, fix), (sql) => db.exec(sql));
  await db.exec(`BEGIN; ${await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8')} COMMIT;`);
  const user = async (name) => (await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ($1) RETURNING id`, [name])).rows[0].id;
  const [author, reviewer] = [await user('Author'), await user('Reviewer')];
  learner = { id: await user('Learner'), roles: [] };
  outsider = { id: await user('Outsider'), roles: [] };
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
  // Learner is enrolled in both courses; the second course is archived after its lesson was published.
  lessons = {
    open: await addLesson('vocabulary-open', content.id, [ids['zh:你好'], ids['zh:学习']]),
    archived: await addLesson('vocabulary-archived', content.id, [ids['zh:你好'], ids['zh:学习']]),
  };
  await db.query(`UPDATE learning.learning_courses SET status = 'archived' WHERE id = $1`, [lessons.archived.courseId]);
  await applyMigrations(db, migrations, (sql) => db.exec(sql));
});

// Published zh lesson (draft → words, exercise, key → published) in its own published course.
async function addLesson(slug, importId, lexemeIds) {
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const curriculum = await one(`INSERT INTO learning.learning_curriculum_versions (language_code, framework_code, edition,
      source_url, retrieved_on, source_hash) VALUES ('zh', 'supplementary', $1, 'https://example.invalid/vocabulary', '2026-10-27', $2)
    RETURNING id`, [slug, 'c'.repeat(64)]);
  const course = await one(`INSERT INTO learning.learning_courses (curriculum_id, language_code, slug, title, status)
    VALUES ($1, 'zh', $2, $2, 'published') RETURNING id`, [curriculum.id, slug]);
  const unit = await one(`INSERT INTO learning.learning_units (course_id, title, position) VALUES ($1, 'Unit', 1) RETURNING id`, [course.id]);
  const lesson = await one(`INSERT INTO learning.learning_lessons (course_id, unit_id, language_code, stable_key, revision, title,
      skill, purpose, position, estimated_minutes, import_id, content)
    VALUES ($1, $2, 'zh', $3, 1, 'Chào hỏi', 'reading', 'lesson', 1, 5, $4, '{}') RETURNING id`, [course.id, unit.id, slug, importId]);
  const exercise = await one(`INSERT INTO learning.learning_exercises (lesson_id, course_id, language_code, type, skill, difficulty,
      prompt, options, guidance, estimated_minutes, position)
    VALUES ($1, $2, 'zh', 'multiple_choice', 'reading', 'basic', 'Chọn đáp án', $3, '{}', 1, 1) RETURNING id`,
  [lesson.id, course.id, JSON.stringify([{ id: 'yes', text: 'Yes' }, { id: 'no', text: 'No' }])]);
  await db.query(`INSERT INTO learning.learning_exercise_keys (exercise_id, grading, explanation)
    VALUES ($1, '{"answer":"yes"}', 'Key')`, [exercise.id]);
  for (const [index, lexemeId] of lexemeIds.entries()) {
    await db.query(`INSERT INTO learning.learning_lesson_lexemes (lesson_id, lexeme_id, language_code, position)
      VALUES ($1, $2, 'zh', $3)`, [lesson.id, lexemeId, index + 1]);
  }
  await db.query(`UPDATE learning.learning_lessons SET status = 'published', published_at = now() WHERE id = $1`, [lesson.id]);
  await db.query(`INSERT INTO learning.learning_enrollments (user_id, course_id) VALUES ($1, $2)`, [learner.id, course.id]);
  return { lessonId: lesson.id, courseId: course.id };
}
after(async () => { await db?.close(); });

const search = (languageCode, q, query = {}) => runWithPool(db, () =>
  service.searchLexemes({ user: learner, input: { query: { languageCode, q, ...query } } }));
const topicPage = (query = {}) => runWithPool(db, () =>
  service.listTopicLexemes({ user: learner, input: { params: { topicId }, query } }));
const cursorOf = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const lessonWords = (lessonId, user = learner) => runWithPool(db, () =>
  service.listLessonLexemes({ user, input: { params: { lessonId } } }));
const texts = async (languageCode, q) => (await search(languageCode, q)).items.map((item) => item.text);

test('lexeme UUID lookup accepts uppercase and mixed case while preserving batch order', async () => {
  const first = (await search('zh', 'nihao')).items[0];
  const second = (await search('zh', 'xuexi')).items[0];
  for (const lexemeId of [first.id, first.id.toUpperCase(), first.id.slice(0, 8).toUpperCase() + first.id.slice(8)]) {
    const result = await runWithPool(db, () => service.getLexeme({ user: learner, input: { params: { lexemeId } } }));
    assert.deepEqual(result, first);
  }
  const missing = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
  assert.deepEqual(await repository.getLexeme({ lexemeIds: [second.id.toUpperCase(), missing, first.id.toUpperCase()] }, db), [second, first]);
  await assert.rejects(runWithPool(db, () => service.getLexeme({ user: learner, input: { params: { lexemeId: missing.toUpperCase() } } })), (error) => error.status === 404);
});

test('migration 013 rewrites only zh pinyin keys that are not in the CC-CEDICT form', async () => {
  const { rows } = await db.query(`SELECT stable_key, normalized_pronunciation AS key FROM learning.learning_lexemes ORDER BY stable_key`);
  assert.deepEqual(Object.fromEntries(rows.map((row) => [row.stable_key, row.key])), {
    "en:don't": null, "en:don't know": null, 'en:ice cream': null, 'zh:你': 'ni', 'zh:你好': 'nihao', 'zh:女儿': 'nuer', 'zh:学习': 'xuexi',
  });
});

test('English curly apostrophes match imported straight apostrophes, including prefixes and cursors', async () => {
  const expected = await search('en', "don't");
  assert.deepEqual(expected.items.map((item) => item.text), ["don't", "don't know"]);
  for (const q of ['don’t', 'don‘t', '  DON’T  ']) {
    assert.deepEqual(await search('en', q), expected, q);
  }
  assert.deepEqual(await texts('en', 'don’'), ["don't", "don't know"]);
  const first = await search('en', 'don’t', { limit: 1 });
  assert.deepEqual(first.items.map((item) => item.text), ["don't"]);
  assert.ok(first.nextCursor);
  const second = await search('en', 'don‘t', { limit: 1, cursor: first.nextCursor });
  assert.deepEqual([second.items.map((item) => item.text), second.nextCursor], [["don't know"], null]);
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

test('lesson words follow lesson visibility: an archived course or a disabled language is 404', async () => {
  assert.deepEqual((await lessonWords(lessons.open.lessonId)).map((item) => item.text), ['你好', '学习']);
  const lessonNotFound = (error) => {
    assert.deepEqual([error.status, error.message], [404, 'Lesson was not found.']);
    return true;
  };
  await assert.rejects(lessonWords(lessons.archived.lessonId), lessonNotFound);
  await db.query(`UPDATE learning.learning_languages SET enabled = false WHERE code = 'zh'`);
  try {
    await assert.rejects(lessonWords(lessons.open.lessonId), lessonNotFound);
  } finally {
    await db.query(`UPDATE learning.learning_languages SET enabled = true WHERE code = 'zh'`);
  }
  await assert.rejects(lessonWords(lessons.open.lessonId, outsider), (error) => {
    assert.deepEqual([error.status, error.message], [403, 'Enroll in this course to view its lessons.']);
    return true;
  });
});
