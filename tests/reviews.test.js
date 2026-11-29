import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';
import { addCard, addCardsFromTopic, deleteCard, getFilterOptions, getReviewSchedule, listCards, listDueCards, nextSchedule, submitReview } from '../src/modules/reviews/reviews.service.js';

let db, pool, user, topic, draftTopic;
const DAY_MS = 24 * 60 * 60 * 1000;

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  await db.exec(`BEGIN; ${await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8')} COMMIT;`);
  // withTransaction only needs connect(); PGlite is a single connection.
  pool = { query: (...args) => db.query(...args), async connect() { return { query: (...args) => db.query(...args), release() {} }; } };
  const [author, reviewer] = (await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ('author'), ('reviewer') RETURNING id`)).rows;
  [user] = (await db.query(`INSERT INTO learning.learning_users (display_name) VALUES ('learner') RETURNING id`)).rows;
  const { rows: [approved] } = await db.query(`INSERT INTO learning.learning_content_imports (manifest_key, manifest_hash, source_references, authored_by, status, reviewed_by, reviewed_at)
    VALUES ('reviews-test', $1, '[]', $2, 'approved', $3, now()) RETURNING id`, ['a'.repeat(64), author.id, reviewer.id]);
  const lexemes = [];
  for (const text of ['母亲', '父亲']) {
    const { rows: [lexeme] } = await db.query(`INSERT INTO learning.learning_lexemes (language_code, stable_key, text, normalized_text, import_id)
      VALUES ('zh', $1, $2, $2, $3) RETURNING id`, [`zh:${text}`, text, approved.id]);
    lexemes.push(lexeme.id);
  }
  [topic, draftTopic] = (await db.query(`INSERT INTO learning.learning_topics (language_code, slug, title, status, import_id)
    VALUES ('zh', 'family', 'Gia đình', 'published', $1), ('zh', 'draft', 'Nháp', 'draft', $1) RETURNING id`, [approved.id])).rows;
  for (const [index, lexemeId] of lexemes.entries()) {
    await db.query(`INSERT INTO learning.learning_topic_lexemes (topic_id, lexeme_id, language_code, position) VALUES ($1, $2, 'zh', $3)`,
      [topic.id, lexemeId, index + 1]);
  }
});
after(async () => { await db?.close(); });

const call = (fn, input) => fn({ user, input, pool });
const review = (body) => call(submitReview, { body: { clientRequestId: randomUUID(), ...body } });
const rejectsWith = (promise, status, code) => assert.rejects(promise, (error) => error.status === status && error.code === code);

test('SM-2 grows the interval 1, 6, then by ease, and a lapse relearns in minutes', () => {
  const now = new Date('2026-10-11T00:00:00Z');
  let card = { easeFactor: 2.5, intervalDays: 0, repetitions: 0, wrongCount: 0, correctStreak: 0 };
  const intervals = [];
  for (let i = 0; i < 3; i += 1) {
    card = nextSchedule(card, 4, now);
    intervals.push(card.intervalDays);
  }
  assert.deepEqual(intervals, [1, 6, 15]);
  assert.equal(card.dueAt.getTime(), now.getTime() + 15 * DAY_MS);
  const lapse = nextSchedule(card, 1, now);
  assert.deepEqual({ ...lapse, dueAt: lapse.dueAt.getTime() - now.getTime() },
    { easeFactor: 1.96, intervalDays: 0, repetitions: 0, wrongCount: 1, correctStreak: 0, dueAt: 10 * 60 * 1000 });
  assert.equal(nextSchedule({ ...card, easeFactor: 1.3 }, 0, now).easeFactor, 1.3);
  assert.equal(nextSchedule({ ...card, easeFactor: 3 }, 5, now).easeFactor, 3);
});

test('adding a topic creates due cards once and keeps existing schedules', async () => {
  assert.deepEqual(await call(addCardsFromTopic, { params: { topicId: topic.id }, body: {} }), { addedCount: 2, existingCount: 0 });
  assert.deepEqual(await call(addCardsFromTopic, { params: { topicId: topic.id }, body: {} }), { addedCount: 0, existingCount: 2 });
  await rejectsWith(call(addCardsFromTopic, { params: { topicId: draftTopic.id }, body: {} }), 404, 'NOT_FOUND');
  const due = await call(listDueCards, { query: { languageCode: 'zh' } });
  assert.equal(due.length, 2);
  assert.deepEqual(due.map(({ version, ease }) => [version, ease]), [[1, 2.5], [1, 2.5]]);
});

test('a review updates the schedule, replays on retry and rejects stale or reused requests', async () => {
  const [first, second] = await call(listDueCards, { query: { languageCode: 'zh' } });
  const body = { cardId: first.id, rating: 4, expectedVersion: 1, clientRequestId: randomUUID() };
  const reviewed = await review(body);
  assert.equal(reviewed.version, 2);
  assert.ok(Math.abs(new Date(reviewed.dueAt) - Date.now() - DAY_MS) < 60 * 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(await review(body))), JSON.parse(JSON.stringify(reviewed)), 'retry replays the stored result');
  await rejectsWith(review({ ...body, rating: 5 }), 409, 'CONFLICT');
  await rejectsWith(review({ cardId: first.id, rating: 5, expectedVersion: 1 }), 409, 'CONFLICT');
  await rejectsWith(review({ cardId: randomUUID(), rating: 5, expectedVersion: 1 }), 404, 'NOT_FOUND');

  const lapsed = await review({ cardId: second.id, rating: 1, expectedVersion: 1 });
  const { rows: [stored] } = await db.query(`SELECT wrong_count, correct_streak, repetitions FROM learning.learning_review_cards WHERE id = $1`, [second.id]);
  assert.deepEqual(stored, { wrong_count: 1, correct_streak: 0, repetitions: 0 });
  const { rows: events } = await db.query(`SELECT quality, card_version FROM learning.learning_review_events ORDER BY card_version, quality`);
  assert.deepEqual(events, [{ quality: 'again', card_version: 1 }, { quality: 'good', card_version: 1 }]);

  assert.equal((await call(listDueCards, { query: { languageCode: 'zh' } })).length, 0);
  const schedule = await call(getReviewSchedule, { query: { languageCode: 'zh' } });
  assert.equal(schedule.dueCount, 0);
  assert.equal(new Date(schedule.nextDueAt).getTime(), new Date(lapsed.dueAt).getTime());
  assert.deepEqual(schedule.cards.map(({ id }) => id), [second.id, first.id]);
});

test('review filters respect owned cards and published topics, with totals beyond the returned queue', async () => {
  const query = { languageCode: 'zh', topicId: topic.id };
  const options = await call(getFilterOptions, { query: { languageCode: 'zh' } });
  assert.deepEqual(options.topics, [{ id: topic.id, title: 'Gia đình' }]);
  const all = await call(listDueCards, { query: { ...query, state: 'all', limit: 1 } });
  const summary = await call(getReviewSchedule, { query: { ...query, state: 'all', summaryOnly: 'true' } });
  assert.equal(all.length, 1);
  assert.equal(summary.matchingCount, 2);
  assert.equal(summary.savedCount, 2);
  assert.deepEqual(summary.cards, []);
  assert.equal(summary.dailyCounts.length, 7);
  const fresh = await call(listDueCards, { query: { ...query, state: 'new' } });
  assert.ok(fresh.length < summary.matchingCount);
  assert.ok(fresh.every((card) => card.version === 1));
  await rejectsWith(call(listDueCards, { query: { ...query, topicId: draftTopic.id } }), 404, 'NOT_FOUND');
});

test('course filters require an enrolled course and SRS can be switched off', async () => {
  await rejectsWith(call(listDueCards, { query: { languageCode: 'zh', courseId: randomUUID() } }), 404, 'NOT_FOUND');
  await db.query(`UPDATE learning.learning_languages SET capabilities = jsonb_set(capabilities, '{features,srs}', 'false') WHERE code = 'zh'`);
  try {
    await rejectsWith(call(listDueCards, { query: { languageCode: 'zh' } }), 403, 'FORBIDDEN');
    await rejectsWith(call(addCardsFromTopic, { params: { topicId: topic.id }, body: {} }), 403, 'FORBIDDEN');
  } finally {
    await db.query(`UPDATE learning.learning_languages SET capabilities = jsonb_set(capabilities, '{features,srs}', 'true') WHERE code = 'zh'`);
  }
});

test('a lapsed card comes back in the same session and other learners cannot review it', async () => {
  const lapsedId = (await db.query('SELECT id FROM learning.learning_review_cards WHERE wrong_count = 1')).rows[0].id;
  // Ten minutes later the relearning card is due again, not tomorrow.
  await db.query("UPDATE learning.learning_review_cards SET due_at = now() - interval '1 second' WHERE id = $1", [lapsedId]);
  const due = await call(listDueCards, { query: { languageCode: 'zh' } });
  assert.deepEqual(due.map(({ id }) => id), [lapsedId]);

  const [stranger] = (await db.query("INSERT INTO learning.learning_users (display_name) VALUES ('stranger') RETURNING id")).rows;
  const body = { cardId: lapsedId, rating: 5, expectedVersion: due[0].version, clientRequestId: randomUUID() };
  await rejectsWith(submitReview({ user: stranger, pool, input: { body } }), 404, 'NOT_FOUND');
  assert.deepEqual(await listDueCards({ user: stranger, pool, input: { query: { languageCode: 'zh' } } }), []);
});

test('cards carry their word, and a single word can be added, listed by state and deleted', async () => {
  const [card] = await call(listDueCards, { query: { languageCode: 'zh' } });
  assert.equal(card.lexeme.id, card.lexemeId);
  assert.equal(card.lexeme.text.length > 0, true);
  assert.equal(typeof card.intervalDays, 'number');
  const schedule = await call(getReviewSchedule, { query: { languageCode: 'zh' } });
  assert.ok(schedule.cards.every((item) => item.lexeme?.id === item.lexemeId));

  const { rows: [approved] } = await db.query(`SELECT import_id FROM learning.learning_lexemes WHERE text = '母亲'`);
  const { rows: [word] } = await db.query(`INSERT INTO learning.learning_lexemes (language_code, stable_key, text, normalized_text, import_id)
    VALUES ('zh', 'zh:老师', '老师', '老师', $1) RETURNING id`, [approved.import_id]);
  const added = await call(addCard, { body: { lexemeId: word.id } });
  assert.equal(added.created, true);
  assert.equal(added.card.lexeme.text, '老师');
  assert.equal(added.card.version, 1);
  const again = await call(addCard, { body: { lexemeId: word.id.toUpperCase() } });
  assert.deepEqual([again.created, again.card.id], [false, added.card.id]);
  await rejectsWith(call(addCard, { body: { lexemeId: randomUUID() } }), 404, 'NOT_FOUND');
  await rejectsWith(call(addCard, { body: { lexemeId: word.id, courseId: randomUUID() } }), 404, 'NOT_FOUND');

  // Newest first, one card per page, the cursor continues after the last card.
  const first = await call(listCards, { query: { languageCode: 'zh', limit: 1 } });
  assert.deepEqual(first.items.map(({ id }) => id), [added.card.id]);
  assert.ok(first.nextCursor);
  const rest = await call(listCards, { query: { languageCode: 'zh', cursor: first.nextCursor } });
  assert.equal(rest.items.length, 2);
  assert.equal(rest.nextCursor, null);
  await rejectsWith(call(listCards, { query: { languageCode: 'zh', cursor: 'nope' } }), 422, 'VALIDATION_ERROR');

  await db.query(`UPDATE learning.learning_review_cards SET interval_days = 30, due_at = now() + interval '30 days' WHERE id = $1`, [card.id]);
  const mastered = await call(listCards, { query: { languageCode: 'zh', state: 'mastered' } });
  assert.deepEqual(mastered.items.map(({ id }) => id), [card.id]);
  const learning = await call(listCards, { query: { languageCode: 'zh', state: 'learning' } });
  assert.ok(!learning.items.some(({ id }) => id === card.id));
  const due = await call(listCards, { query: { languageCode: 'zh', state: 'due' } });
  assert.ok(due.items.some(({ id }) => id === added.card.id));
  assert.ok(!due.items.some(({ id }) => id === card.id));

  const [stranger] = (await db.query("INSERT INTO learning.learning_users (display_name) VALUES ('other') RETURNING id")).rows;
  await rejectsWith(deleteCard({ user: stranger, pool, input: { params: { cardId: added.card.id } } }), 404, 'NOT_FOUND');
  assert.deepEqual(await call(deleteCard, { params: { cardId: added.card.id } }), { success: true });
  await rejectsWith(call(deleteCard, { params: { cardId: added.card.id } }), 404, 'NOT_FOUND');
  // Deleting a reviewed card removes its history with it.
  const reviewedId = (await db.query('SELECT card_id FROM learning.learning_review_events LIMIT 1')).rows[0].card_id;
  assert.deepEqual(await call(deleteCard, { params: { cardId: reviewedId } }), { success: true });
  const { rows: [left] } = await db.query('SELECT count(*)::int AS n FROM learning.learning_review_events WHERE card_id = $1', [reviewedId]);
  assert.equal(left.n, 0);
});
