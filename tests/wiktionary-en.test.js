import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { buildEnglishLexemes, normalizeEnglish, parseWiktionaryEnglish } from '../scripts/lib/wiktionary-en.js';
import { insertLexemes } from '../scripts/lib/dictionary-import.js';
import { createRepository } from '../src/modules/vocabulary/vocabulary.repository.js';

const audio = 'https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ab/En-us-hi.ogg/En-us-hi.ogg.mp3';
const sample = [
  { word: 'run', lang_code: 'en', pos: 'noun', sounds: [{ ipa: 'ˈrən', tags: ['US'] }],
    senses: [{ glosses: ['Sự chạy.'], examples: [{ text: 'at a run', translation: 'đang chạy' }] }] },
  { word: 'run', lang_code: 'en', pos: 'verb',
    senses: [{ glosses: ['Chạy.'], examples: [{ text: 'to run down a slope', translation: 'chạy xuống con đường dốc' }, { text: 'to run fast' }, { text: 'third example' }] },
      { glosses: ['Lỗi'], tags: ['error-lua-exec'] }, { glosses: ['Sự chạy.'] }] },
  { word: 'children', lang_code: 'en', pos: 'noun', senses: [{ glosses: ['Số nhiều của child'], tags: ['form-of'], form_of: [{ word: 'child' }] }] },
  { word: 'Polish', lang_code: 'en', pos: 'adj', senses: [{ glosses: ['(Thuộc) Ba Lan.'] }] },
  { word: 'polish', lang_code: 'en', pos: 'verb', senses: [{ glosses: ['Đánh bóng.'] }] },
  { word: 'hi', lang_code: 'en', pos: 'intj', sounds: [{ ipa: 'ˈhɑɪ' }, { audio: 'En-us-hi.ogg', mp3_url: audio }], senses: [{ glosses: ['Này!, ê! (gọi, chào).'] }] },
  { word: 'library', lang_code: 'en', pos: 'noun', senses: [{ glosses: ['Thư viện, phòng đọc sách.'] }] },
  { word: 'empty', lang_code: 'en', pos: 'noun', senses: [{ glosses: [] }] },
].map((entry) => JSON.stringify(entry)).join('\n') + '\n{broken json\n' + JSON.stringify({ word: 'chat', lang_code: 'fr', senses: [] });
let db;

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  await db.exec(`BEGIN; ${await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8')} COMMIT;`);
});
after(async () => { await db?.close(); });

test('builder merges parts of speech per spelling, keeps inflections and drops broken senses', () => {
  assert.equal(normalizeEnglish('  Don’t   Stop '), "don't stop");
  const { entries, rejected, otherLanguages } = parseWiktionaryEnglish(sample);
  assert.deepEqual([entries.length, rejected, otherLanguages], [8, 1, 1]);
  const { lexemes, skippedSenses } = buildEnglishLexemes(entries);
  assert.equal(skippedSenses, 2);
  const byKey = Object.fromEntries(lexemes.map((lexeme) => [lexeme.stableKey, lexeme]));
  assert.deepEqual(Object.keys(byKey).sort(), ['en:children', 'en:hi', 'en:library', 'en:polish', 'en:run']);
  assert.deepEqual(byKey['en:run'].senses, [
    { gloss: 'Sự chạy.', locale: 'vi', partOfSpeech: 'noun' },
    { gloss: 'Chạy.', locale: 'vi', partOfSpeech: 'verb' },
    { gloss: 'Sự chạy.', locale: 'vi', partOfSpeech: 'verb' },
  ]);
  assert.deepEqual(byKey['en:run'].attributes.examples, [
    { text: 'at a run', translation: 'đang chạy', explanationLocale: 'vi', senseIndex: 1 },
    { text: 'to run down a slope', translation: 'chạy xuống con đường dốc', explanationLocale: 'vi', senseIndex: 2 },
    { text: 'to run fast', explanationLocale: 'vi', senseIndex: 2 },
  ]);
  assert.equal(byKey['en:run'].pronunciation, 'ˈrən');
  assert.equal(byKey['en:polish'].text, 'polish');
  assert.equal(byKey['en:polish'].senses.length, 2);
  assert.deepEqual(byKey['en:hi'].attributes, { source: 'vi.wiktionary', audioUrl: audio, audioSource: 'wikimedia-commons' });
  assert.equal(byKey['en:children'].senses[0].gloss, 'Số nhiều của child');
});

test('import skips course words and the API repository serves Vietnamese senses with examples per sense', async () => {
  const { rows: [author] } = await db.query(`INSERT INTO learning.learning_users (display_name, status) VALUES ('Wiktionary test', 'suspended') RETURNING id`);
  const { rows: [reviewer] } = await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ('Reviewer') RETURNING id`);
  const imported = async (key) => (await db.query(`INSERT INTO learning.learning_content_imports
    (manifest_key, manifest_hash, source_references, authored_by) VALUES ($1, $2, '[]', $3) RETURNING id`, [key, 'a'.repeat(64), author.id])).rows[0].id;
  const course = await imported('ielts-test');
  await db.query(`INSERT INTO learning.learning_lexemes (language_code, stable_key, text, normalized_text, import_id)
    VALUES ('en', 'en:library', 'library', 'library', $1)`, [course]);
  const wiktionary = await imported('vi-wiktionary-en');
  const { lexemes } = buildEnglishLexemes(parseWiktionaryEnglish(sample).entries);
  const result = await insertLexemes(db, { importId: wiktionary, languageCode: 'en', pronunciationType: 'ipa', lexemes, batchSize: 2 });
  assert.deepEqual(result, { inserted: 4, skippedExisting: 1, meanings: 7 });
  const { rows } = await db.query(`SELECT text, pronunciation, pronunciation_type FROM learning.learning_lexemes WHERE import_id = $1 ORDER BY text`, [wiktionary]);
  assert.deepEqual(rows.map((row) => [row.text, row.pronunciation, row.pronunciation_type]),
    [['children', null, null], ['hi', 'ˈhɑɪ', 'ipa'], ['polish', null, null], ['run', 'ˈrən', 'ipa']]);
  await db.query(`UPDATE learning.learning_content_imports SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [wiktionary, reviewer.id]);
  const repository = createRepository(db);
  const found = await repository.searchLexemes({ languageCode: 'en', text: 'ru', limit: 5, locale: 'vi' });
  assert.deepEqual(found.items.map((item) => item.text), ['run']);
  assert.equal(found.items[0].pronunciationType, 'ipa');
  assert.deepEqual(found.items[0].traditional, []);
  assert.deepEqual(found.items[0].meanings, [
    { senseIndex: 1, locale: 'vi', partOfSpeech: 'noun', gloss: 'Sự chạy.', examples: ['at a run — đang chạy'] },
    { senseIndex: 2, locale: 'vi', partOfSpeech: 'verb', gloss: 'Chạy.', examples: ['to run down a slope — chạy xuống con đường dốc', 'to run fast'] },
    { senseIndex: 3, locale: 'vi', partOfSpeech: 'verb', gloss: 'Sự chạy.' },
  ]);
  const byGloss = await repository.searchLexemes({ languageCode: 'en', text: 'đánh bóng', limit: 5, locale: 'vi' });
  assert.deepEqual(byGloss.items.map((item) => item.text), ['polish']);
  assert.equal((await repository.searchLexemes({ languageCode: 'en', text: 'hi', limit: 5, locale: 'vi' })).items[0].audioUrl, audio);
});
