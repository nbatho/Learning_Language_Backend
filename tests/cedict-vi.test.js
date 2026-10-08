import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { formatReferences, insertVietnameseSenses, parseJsonl, validateEntries } from '../scripts/lib/cedict-vi.js';
import { createRepository } from '../src/modules/vocabulary/vocabulary.repository.js';

let db, author, reviewer;
const ids = {};
const entries = [
  { id: 'zh:母亲', text: '母亲', pinyin: 'mǔqīn', en: ['mother'], vi: ['mẹ'] },
  { id: 'zh:狗', text: '狗', pinyin: 'gǒu', en: ['dog', 'CL:隻|只[zhi1],條|条[tiao2]'], vi: ['con chó', 'lượng từ: 隻|只[zhi1], 條|条[tiao2]'] },
  // Course word with reviewed Vietnamese senses: kept as is.
  { id: 'zh:学习', text: '学习', pinyin: 'xuéxí', en: ['to learn'], vi: ['học tập'] },
  { id: 'zh:麒麟', text: '麒麟', pinyin: 'qílín', en: ['qilin'], vi: ['kỳ lân'] },
];

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  await db.exec(`BEGIN; ${await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8')} COMMIT;`);
  [author, reviewer] = (await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ('author'), ('reviewer') RETURNING id`)).rows;
  const { rows: [words] } = await db.query(`INSERT INTO learning.learning_content_imports (manifest_key, manifest_hash, source_references, authored_by, status, reviewed_by, reviewed_at)
    VALUES ('cc-cedict-zh', $1, '[]', $2, 'approved', $3, now()) RETURNING id`, ['b'.repeat(64), author.id, reviewer.id]);
  for (const [key, text, senses] of [['zh:母亲', '母亲', [['en', 'mother']]], ['zh:狗', '狗', [['en', 'dog'], ['en', 'CL:隻|只[zhi1],條|条[tiao2]']]],
    ['zh:学习', '学习', [['en', 'to learn'], ['vi', 'học']]]]) {
    const { rows: [lexeme] } = await db.query(`INSERT INTO learning.learning_lexemes (language_code, stable_key, text, normalized_text, import_id)
      VALUES ('zh', $1, $2, $2, $3) RETURNING id`, [key, text, words.id]);
    ids[key] = lexeme.id;
    const perLocale = {};
    for (const [locale, gloss] of senses) {
      perLocale[locale] = (perLocale[locale] ?? 0) + 1;
      await db.query(`INSERT INTO learning.learning_meanings (lexeme_id, locale, sense_index, gloss) VALUES ($1, $2, $3, $4)`,
        [lexeme.id, locale, perLocale[locale], gloss]);
    }
  }
});
after(async () => { await db?.close(); });

test('validation keeps senses aligned and CC-CEDICT references intact', () => {
  assert.deepEqual(validateEntries(entries), { errors: [], warnings: [] });
  const { errors, warnings } = validateEntries([
    { id: 'zh:狗', en: ['dog', 'CL:隻|只[zhi1]'], vi: ['con chó'] },
    { id: 'zh:猫', en: ['cat (CL:隻|只[zhi1])', 'Taiwan pr. [mao2]'], vi: ['con mèo (lượng từ: 只)', ' '] },
    { id: 'zh:视频', en: ['video'], vi: ['video'] },
    { id: 'zh:视频', en: ['video'], vi: ['video'] },
  ]);
  assert.deepEqual(errors, ['zh:狗: expected one Vietnamese sense per English sense (2 en, 1 vi)',
    'zh:猫#1: lost reference 隻|只[zhi1]', 'zh:猫#2: empty sense', 'zh:视频: listed twice']);
  assert.deepEqual(warnings, ['zh:视频#1: unchanged "video"']);
  assert.throws(() => parseJsonl('{"id":1}\nnot json', 'vi.jsonl'), /vi\.jsonl line 2/);
});

test('references render as simplified form with tone-marked pinyin', () => {
  assert.equal(formatReferences('lượng từ: 隻|只[zhi1], 條|条[tiao2]'), 'lượng từ: 只 (zhī), 条 (tiáo)');
  assert.equal(formatReferences('cách đọc ở Đài Loan: [gu2 tou5]'), 'cách đọc ở Đài Loan: gútou');
  assert.equal(formatReferences('bắt nguồn từ 綠帽子|绿帽子[lu:4 mao4 zi5]'), 'bắt nguồn từ 绿帽子 (lǜmàozi)');
});

test('Vietnamese senses stay hidden until their import is approved and keep the English senses', async () => {
  const { rows: [contentImport] } = await db.query(`INSERT INTO learning.learning_content_imports (manifest_key, manifest_hash, source_references, authored_by)
    VALUES ('cc-cedict-vi-topics', $1, '[]', $2) RETURNING id`, ['c'.repeat(64), author.id]);
  const result = await insertVietnameseSenses(db, { importId: contentImport.id, entries });
  assert.deepEqual(result, { insertedLexemes: 2, skippedExistingVietnamese: 1, meanings: 3, unresolvedLexemes: 1, unresolved: ['zh:麒麟'] });

  const repository = createRepository(db);
  const draft = await repository.getLexeme({ lexemeId: ids['zh:狗'], locale: 'vi' });
  assert.deepEqual(draft.meanings.map((meaning) => [meaning.locale, meaning.gloss]), [['en', 'dog'], ['en', 'CL:隻|只[zhi1],條|条[tiao2]']]);
  assert.equal((await repository.searchLexemes({ languageCode: 'zh', text: 'mẹ', limit: 10, locale: 'vi' })).items.length, 0);

  await db.query(`UPDATE learning.learning_content_imports SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [contentImport.id, reviewer.id]);
  const dog = await repository.getLexeme({ lexemeId: ids['zh:狗'], locale: 'vi' });
  assert.deepEqual(dog.meanings.map((meaning) => [meaning.locale, meaning.senseIndex, meaning.gloss]),
    [['vi', 1, 'con chó'], ['vi', 2, 'lượng từ: 只 (zhī), 条 (tiáo)']]);
  assert.equal((await repository.getLexeme({ lexemeId: ids['zh:学习'], locale: 'vi' })).meanings[0].gloss, 'học');
  assert.deepEqual((await repository.searchLexemes({ languageCode: 'zh', text: 'mẹ', limit: 10, locale: 'vi' })).items.map((item) => item.text), ['母亲']);
  const { rows: [{ count }] } = await db.query(`SELECT count(*)::int FROM learning.learning_meanings WHERE locale = 'en' AND lexeme_id = ANY($1::uuid[])`,
    [Object.values(ids)]);
  assert.equal(count, 4, 'English senses are kept');
});

test('import refuses translations made from different English senses', async () => {
  await assert.rejects(insertVietnameseSenses(db, { importId: null, entries: [{ id: 'zh:母亲', en: ['mom'], vi: ['mẹ'] }] }),
    /English senses changed since translation for 1 lexemes: zh:母亲/);
});
