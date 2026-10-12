import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { buildLexemes, normalizePinyin, parseCedict, toDisplayPinyin } from '../scripts/lib/cedict.js';
import { insertLexemes } from '../scripts/lib/dictionary-import.js';
import { createRepository } from '../src/modules/vocabulary/vocabulary.repository.js';

const sample = `# CC-CEDICT
#! format=ts
#! license=https://creativecommons.org/licenses/by-sa/4.0/
#! date=2026-10-01T23:26:37Z
學習 学习 [xue2 xi2] /to learn; to study/
行 行 [hang2] /row; line/profession/
行 行 [xing2] /to walk; to go/OK!/
東 东 [Dong1] /surname Dong/
東 东 [dong1] /east/
發 发 [fa1] /to send out/
髮 发 [fa4] /hair/
西安 西安 [Xi1 an1] /Xi'an, capital of Shaanxi/
一點兒 一点儿 [yi1 dian3 r5] /a little/
綠 绿 [lu:4] /green/
䶊 衄 [nu:4] /old variant of 衄[nu:4]/
broken line without brackets
`;
let db;

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  await db.exec(`BEGIN; ${await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8')} COMMIT;`);
});
after(async () => { await db?.close(); });

test('numbered pinyin converts to joined tone-marked pinyin and a toneless search key', () => {
  const cases = [
    ['xue2 xi2', 'xuéxí', 'xuexi'], ['Xi1 an1', "Xī'ān", 'xian'], ['yi1 dian3 r5', 'yīdiǎnr', 'yidianr'],
    ['lu:4', 'lǜ', 'lu'], ['gui4', 'guì', 'gui'], ['liu2', 'liú', 'liu'], ['dou1', 'dōu', 'dou'],
    ['Bei3 jing1', 'Běijīng', 'beijing'], ['ma5', 'ma', 'ma'], ['Ya4 dang1 · Si1 mi4', 'Yàdāng·Sīmì', 'yadangsimi'],
    ['san1 D da3 yin4', 'sān D dǎyìn', 'sanddayin'], ['ping2 an1', "píng'ān", 'pingan'], ['shi2ke4', 'shíkè', 'shike'], ['Xue2 xi2 Qiang2 guo2', 'Xuéxí Qiángguó', 'xuexiqiangguo'],
  ];
  for (const [numbered, display, key] of cases) {
    assert.equal(toDisplayPinyin(numbered), display, numbered);
    assert.equal(normalizePinyin(display), key, numbered);
  }
});

test('parser reads the header and rejects malformed lines; builder merges readings and drops variant-only entries', () => {
  const { header, entries, rejected } = parseCedict(sample);
  assert.equal(header.format, 'ts');
  assert.equal(entries.length, 11);
  assert.equal(rejected.length, 1);
  const { lexemes, referenceOnly } = buildLexemes(entries);
  assert.equal(referenceOnly, 1);
  const byKey = Object.fromEntries(lexemes.map((lexeme) => [lexeme.stableKey, lexeme]));
  assert.deepEqual(Object.keys(byKey).sort(), ['zh:一点儿', 'zh:东', 'zh:发|fa1', 'zh:发|fa4', 'zh:学习', 'zh:绿', 'zh:行|hang2', 'zh:行|xing2', 'zh:西安'].sort());
  assert.deepEqual(byKey['zh:东'].senses, [{ gloss: 'surname Dong', locale: 'en' }, { gloss: 'east', locale: 'en' }]);
  assert.equal(byKey['zh:东'].pronunciation, 'dōng', 'the common-noun reading is displayed');
  assert.deepEqual(byKey['zh:发|fa4'].attributes, { source: 'cc-cedict', traditional: ['髮'], cedictPinyin: 'fa4' });
  assert.equal(byKey['zh:行|xing2'].normalizedPronunciation, 'xing');
});

test('import skips headwords already in the dictionary and stores English senses on a draft import', async () => {
  const { rows: [author] } = await db.query(`INSERT INTO learning.learning_users (display_name, status) VALUES ('CEDICT test', 'suspended') RETURNING id`);
  const imported = async (key) => (await db.query(`INSERT INTO learning.learning_content_imports
    (manifest_key, manifest_hash, source_references, authored_by) VALUES ($1, $2, '[]', $3) RETURNING id`, [key, 'e'.repeat(64), author.id])).rows[0].id;
  const hsk = await imported('hsk-test');
  await db.query(`INSERT INTO learning.learning_lexemes (language_code, stable_key, text, normalized_text, pronunciation, normalized_pronunciation, import_id)
    VALUES ('zh', 'zh:学习', '学习', '学习', 'xuéxí', 'xuexi', $1)`, [hsk]);
  const { lexemes } = buildLexemes(parseCedict(sample).entries);
  const cedict = await imported('cc-cedict-zh');
  const result = await insertLexemes(db, { importId: cedict, languageCode: 'zh', pronunciationType: 'pinyin', lexemes, batchSize: 4 });
  assert.deepEqual(result, { inserted: 8, skippedExisting: 1, meanings: 11 });
  const { rows } = await db.query(`SELECT l.stable_key, l.pronunciation, l.normalized_pronunciation, array_agg(m.gloss ORDER BY m.sense_index) AS glosses,
      bool_and(m.locale = 'en') AS english
    FROM learning.learning_lexemes l JOIN learning.learning_meanings m ON m.lexeme_id = l.id
    WHERE l.import_id = $1 GROUP BY l.id ORDER BY l.stable_key`, [cedict]);
  assert.equal(rows.length, 8);
  assert.ok(rows.every((row) => row.english));
  assert.deepEqual(rows.find((row) => row.stable_key === 'zh:行|xing2'), { stable_key: 'zh:行|xing2', pronunciation: 'xíng',
    normalized_pronunciation: 'xing', glosses: ['to walk; to go', 'OK!'], english: true });
  await assert.rejects(insertLexemes(db, { importId: cedict, languageCode: 'zh', pronunciationType: 'pinyin', lexemes: [{ ...lexemes[0], stableKey: 'zh:学习', normalizedText: 'new' }] }), /already belongs/);

  const { rows: [reviewer] } = await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ('Reviewer') RETURNING id`);
  await db.query(`UPDATE learning.learning_content_imports SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [cedict, reviewer.id]);
  const { rows: [hair] } = await db.query(`SELECT id FROM learning.learning_lexemes WHERE stable_key = 'zh:发|fa4'`);
  assert.deepEqual(await createRepository(db).getLexeme({ lexemeId: hair.id, locale: 'vi' }), {
    id: hair.id, languageCode: 'zh', text: '发', pronunciation: 'fà', pronunciationType: 'pinyin', traditional: ['髮'],
    meanings: [{ senseIndex: 1, locale: 'en', partOfSpeech: null, gloss: 'hair' }], audioUrl: null,
  });
});
