import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { z } from 'zod';
import YAML from 'yaml';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { contracts, dataSchemas } from '../src/routes/contracts.js';
import { runWithPool } from '../src/database/pool.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { seedRadicalGuides } from '../scripts/lib/radical-guides.js';
import * as service from '../src/modules/handwriting/handwriting.service.js';
import * as repository from '../src/modules/handwriting/handwriting.repository.js';
import catalog from '../data/handwriting/radical-guides.json' with { type: 'json' };
import sources from '../data/handwriting/sources.json' with { type: 'json' };

const base = '/api/v2/handwriting';
const config = parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 5000 });
let db, pool, app, queryCount = 0;
const get = (path, token = 'learner') => request(app).get(`${base}${path}`).set('Authorization', `Bearer ${token}`);

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  await db.query("INSERT INTO learning.learning_languages (code, name) VALUES ('zh', 'Chinese'), ('en', 'English')");
  pool = { query: (...args) => { queryCount++; return db.query(...args); } };
  pool.connect = async () => ({ query: pool.query, release() {} });
  await seedRadicalGuides(pool, catalog);
  app = createApp({ config, pool, verifyAccessToken: async (token) => token === 'learner'
    ? { id: 'learner', roles: ['learner'] } : null });
});
after(async () => { await db?.close(); });

test('all 214 radicals have unique identities and complete ordered drawing steps', () => {
  assert.deepEqual(catalog.map((guide) => guide.radicalNumber), Array.from({ length: 214 }, (_, i) => i + 1));
  for (const field of ['guideId', 'character', 'symbol']) assert.equal(new Set(catalog.map((guide) => guide[field])).size, 214);
  const schema = z.fromJSONSchema(dataSchemas.RadicalGuide);
  for (const guide of catalog) {
    assert.ok(schema.safeParse(guide).success, guide.character);
    assert.equal(guide.languageCode, 'zh');
    assert.equal(guide.symbol.codePointAt(0), 0x2f00 + guide.radicalNumber - 1);
    assert.equal(guide.strokeCount, guide.strokes.length);
    assert.deepEqual(guide.strokes.map((stroke) => stroke.order), Array.from({ length: guide.strokeCount }, (_, i) => i + 1));
    for (const field of ['meaningVi', 'meaningEn', 'pinyin', 'relatedCharacters']) assert.equal(guide[field], undefined);
    for (const stroke of guide.strokes) {
      assert.match(stroke.path, /^M /);
      assert.ok(stroke.median.length >= 2);
      assert.ok(stroke.median.every((point) => point.length === 2 && point.every(Number.isFinite)));
      assert.deepEqual(stroke.startPoint, stroke.median[0]);
      assert.deepEqual(stroke.endPoint, stroke.median.at(-1));
      assert.equal(stroke.nextOrder, stroke.order < guide.strokeCount ? stroke.order + 1 : null);
      assert.match(stroke.instruction, /đặt bút.*đi theo.*nhấc bút/);
    }
  }
  // Check selected known shapes and the final rare radical, not only the JSON schema.
  for (const [number, character, count] of [[1, '一', 1], [9, '人', 2], [75, '木', 4], [85, '水', 4], [214, '龠', 17]]) {
    assert.equal(catalog[number - 1].character, character);
    assert.equal(catalog[number - 1].strokeCount, count);
  }
  const bytes = readFileSync(new URL('../data/handwriting/radical-guides.json', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sources.catalogSha256);
  assert.match(readFileSync(new URL('../data/handwriting/ARPHICPL.TXT', import.meta.url), 'utf8'), /ARPHIC PUBLIC LICENSE/);
  assert.match(readFileSync(new URL('../data/handwriting/UNICODE-LICENSE.txt', import.meta.url), 'utf8'), /UNICODE LICENSE V3/);
});

test('handwriting exposes only read routes', () => {
  assert.deepEqual(contracts.handwriting.map((operation) => [operation.method, operation.path]), [
    ['get', '/study-content'], ['get', '/guides'], ['get', '/guides/:character'],
  ]);
});

test('study content returns published starter characters and their original stroke data', async () => {
  const { data } = (await get('/study-content?languageCode=zh').expect(200)).body;
  assert.ok(z.fromJSONSchema(dataSchemas.HanziStudyContent).safeParse(data).success);
  assert.ok(data.characters.some((entry) => entry.character === data.defaultCharacter));
  const character = data.characters.find((entry) => entry.character === '你');
  assert.equal(character.pinyin, 'nǐ');
  assert.equal(character.strokes.length, 7);
  assert.ok(data.commonRadicals.some((radical) => radical.symbol === '氵' && radical.guide === '水'));
  await get('/study-content?languageCode=en').expect(422);
});

test('pagination visits every radical exactly once and does not put stroke paths into the list', async () => {
  const guides = [];
  let cursor;
  do {
    const page = (await get(`/guides?languageCode=zh&limit=100${cursor ? `&cursor=${cursor}` : ''}`).expect(200)).body.data;
    for (const guide of page.items) {
      assert.ok(z.fromJSONSchema(dataSchemas.RadicalSummary).safeParse(guide).success);
      assert.equal(guide.strokes, undefined);
      assert.equal(guide.guidance, undefined);
      assert.equal(guide.coordinateSystem, undefined);
    }
    guides.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(guides.map((guide) => guide.radicalNumber), Array.from({ length: 214 }, (_, i) => i + 1));
  const defaultPage = (await get('/guides?languageCode=zh').expect(200)).body.data;
  assert.equal(defaultPage.items.length, 20);
  assert.equal(defaultPage.nextCursor, '20');
  assert.deepEqual((await get('/guides?languageCode=zh&cursor=214').expect(200)).body.data, { items: [], nextCursor: null });
  const last = (await get('/guides?languageCode=zh&limit=1&cursor=213').expect(200)).body.data;
  assert.equal(last.items[0].character, '龠');
  assert.equal(last.nextCursor, null);
});

test('every radical detail reads the imported drawing steps without creating learner records', async () => {
  for (const guide of catalog) {
    const data = (await get(`/guides/${encodeURIComponent(guide.character)}`).expect(200)).body.data;
    assert.deepEqual(data, guide);
  }
  const writes = (await db.query(`SELECT (SELECT count(*) FROM learning.learning_attempts)::int AS attempts,
    (SELECT count(*) FROM learning.learning_activities)::int AS activities`)).rows[0];
  assert.deepEqual(writes, { attempts: 0, activities: 0 });
});

test('import is idempotent and API reads updated database guidance instead of a runtime JSON snapshot', async () => {
  assert.equal(await seedRadicalGuides(pool, catalog), 214);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM learning.learning_radical_guides')).rows[0].count, 214);
  await db.query(`UPDATE learning.learning_radical_guides SET guidance=$1::jsonb WHERE character=$2`,
    [JSON.stringify(['Hướng dẫn được cập nhật trong database.']), '水']);
  try {
    assert.deepEqual((await get('/guides/%E6%B0%B4').expect(200)).body.data.guidance, ['Hướng dẫn được cập nhật trong database.']);
  } finally { await seedRadicalGuides(pool, catalog); }
});

test('import rejects incomplete catalogs, incorrect step order and endpoints before database writes', async () => {
  const noDatabase = { connect() { throw new Error('Unexpected connection'); } };
  await assert.rejects(seedRadicalGuides(noDatabase, catalog.slice(1)), /214/);
  for (const mutate of [
    (guides) => { guides[0].strokes[0].nextOrder = 2; },
    (guides) => { guides[0].strokes[0].startPoint = [0, 0]; },
    (guides) => { guides[0].strokes[0].median = []; },
    (guides) => { guides[0].languageCode = 'en'; },
    (guides) => { guides[1].guideId = guides[0].guideId; },
  ]) {
    const invalid = structuredClone(catalog);
    mutate(invalid);
    await assert.rejects(seedRadicalGuides(noDatabase, invalid), (error) => !error.message.includes('Unexpected connection'));
  }
});

test('failed imports roll back the entire catalog, and SQL rejects non-Chinese or inconsistent stroke counts', async () => {
  let released = false;
  const failingPool = { connect: async () => ({
    async query(sql, values) {
      const result = await db.query(sql, values);
      if (sql.includes('INSERT INTO learning.learning_radical_guides')) throw new Error('Simulated import failure');
      return result;
    },
    release() { released = true; },
  }) };
  const changed = structuredClone(catalog);
  changed[0].guidance = ['Changes must be rolled back.'];
  await assert.rejects(seedRadicalGuides(failingPool, changed), /Simulated import failure/);
  assert.equal(released, true);
  assert.deepEqual((await get(`/guides/${encodeURIComponent('一')}`).expect(200)).body.data, catalog[0]);
  for (const sql of [
    "UPDATE learning.learning_radical_guides SET language_code='en' WHERE radical_number=1",
    'UPDATE learning.learning_radical_guides SET stroke_count=2 WHERE radical_number=1',
    'UPDATE learning.learning_radical_guides SET radical_number=215 WHERE radical_number=1',
  ]) await assert.rejects(db.query(sql), { code: '23514' });
});

test('symbols and unambiguous component or simplified forms resolve to their base radical', async () => {
  for (const [alias, baseCharacter] of [['⽔', '水'], ['氵', '水'], ['亻', '人'], ['讠', '言'], ['龙', '龍'], ['青', '靑']]) {
    const data = (await get(`/guides/${encodeURIComponent(alias)}?languageCode=zh`).expect(200)).body.data;
    assert.equal(data.character, baseCharacter);
    assert.deepEqual(data, catalog.find((guide) => guide.character === baseCharacter));
  }
  // 月 is its own radical even though it is also a component form of 肉.
  assert.equal((await get('/guides/%E6%9C%88').expect(200)).body.data.radicalNumber, 74);
  await get(`/guides/${encodeURIComponent('阝')}`).expect(404);
  for (const character of ['汉', '好', 'A', '😀']) await get(`/guides/${encodeURIComponent(character)}`).expect(404);
});

test('all routes require authentication and unsupported languages are rejected before repository queries', async () => {
  for (const path of ['/guides?languageCode=zh', '/guides/%E6%B0%B4']) await request(app).get(`${base}${path}`).expect(401);
  await get('/guides?languageCode=zh', 'invalid').expect(401);
  const count = queryCount;
  for (const language of ['en', 'fr', 'ZH']) {
    await get(`/guides?languageCode=${language}`).expect(422);
    await get(`/guides/%E6%B0%B4?languageCode=${language}`).expect(422);
  }
  assert.equal(queryCount, count);
  const noDatabase = { query: () => { throw new Error('Unexpected query'); } };
  await assert.rejects(runWithPool(noDatabase, () => service.listStrokeGuides({ input: { query: { languageCode: 'en' } } })), { status: 422 });
  await assert.rejects(runWithPool(noDatabase, () => service.getStrokeGuide({ input: { params: { character: '水' }, query: { languageCode: 'en' } } })), { status: 422 });
});

test('invalid pagination, multiple characters and unknown fields fail validation', async () => {
  const count = queryCount;
  for (const query of ['', '?languageCode=zh&limit=0', '?languageCode=zh&limit=101', '?languageCode=zh&limit=abc',
    '?languageCode=zh&cursor=0', '?languageCode=zh&cursor=01', '?languageCode=zh&cursor=215',
    '?languageCode=zh&cursor=-1', '?languageCode=zh&cursor=1.5', '?languageCode=zh&cursor=abc',
    '?languageCode=zh&cursor=%27%3BDROP%20TABLE', '?languageCode=zh&userId=other']) {
    await get(`/guides${query}`).expect(422);
  }
  await get(`/guides/${encodeURIComponent('水木')}`).expect(422);
  await get('/guides/%E6%B0%B4?courseId=other').expect(422);
  assert.equal(queryCount, count);
});

test('turning off Chinese hides both catalog and details, regardless of English configuration', async () => {
  await db.query("UPDATE learning.learning_languages SET enabled=false WHERE code='zh'");
  try {
    assert.equal((await get('/guides?languageCode=zh').expect(404)).body.error.code, 'NOT_FOUND');
    assert.equal((await get('/guides/%E6%B0%B4').expect(404)).body.error.code, 'NOT_FOUND');
    await get('/study-content?languageCode=zh').expect(404);
  } finally { await db.query("UPDATE learning.learning_languages SET enabled=true WHERE code='zh'"); }
  await db.query("UPDATE learning.learning_languages SET enabled=false WHERE code='en'");
  try { await get('/guides?languageCode=zh').expect(200); await get('/guides/%E6%B0%B4').expect(200); }
  finally { await db.query("UPDATE learning.learning_languages SET enabled=true WHERE code='en'"); }
});

test('there is no submission or grading endpoint, and legacy functions cannot fabricate an attempt', async () => {
  for (const method of ['post', 'put', 'patch', 'delete']) {
    await request(app)[method](`${base}/attempts`).set('Authorization', 'Bearer learner').send({ character: '水' }).expect(404);
  }
  await assert.rejects(service.evaluateHandwriting(), { status: 405, code: 'METHOD_NOT_ALLOWED' });
  await assert.rejects(repository.evaluateHandwriting(undefined, pool), { status: 405, code: 'METHOD_NOT_ALLOWED' });
});

test('OpenAPI documents the Chinese-only guide schemas, coordinate system and absence of grading', async () => {
  const document = YAML.parse((await request(app).get('/openapi.yaml').expect(200)).text);
  const list = document.paths[`${base}/guides`].get;
  const detail = document.paths[`${base}/guides/{character}`].get;
  assert.equal(list['x-implementation-status'], 'implemented');
  assert.equal(detail['x-implementation-status'], 'implemented');
  assert.deepEqual(list.parameters.find((parameter) => parameter.name === 'languageCode').schema.enum, ['zh']);
  assert.deepEqual(detail.parameters.find((parameter) => parameter.name === 'languageCode').schema.enum, ['zh']);
  assert.equal(document.paths[`${base}/attempts`], undefined);
  assert.equal(document.components.schemas.RadicalGuide.properties.strokes.items.properties.median.items.items.minimum, -1024);
});
