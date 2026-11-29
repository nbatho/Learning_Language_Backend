import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
const CARD_COLUMNS = `c.id, c.lexeme_id AS "lexemeId", c.due_at AS "dueAt", c.version,
  c.ease_factor::float8 AS ease, c.interval_days AS "intervalDays"`;
// A card counts as mastered once its interval reaches three weeks (the usual "mature" threshold).
export const MASTERED_DAYS = 21;
// SQL condition on alias c for each card state of GET /reviews/cards.
const CARD_STATES = {
  due: 'c.due_at <= now()',
  learning: `c.interval_days < ${MASTERED_DAYS}`,
  mastered: `c.interval_days >= ${MASTERED_DAYS}`,
};
// A card belongs to a course when its word is taught in a published, non-assessment lesson of that course.
const IN_COURSE = `EXISTS (SELECT 1 FROM learning.learning_lesson_lexemes ll
  JOIN learning.learning_lessons l ON l.id = ll.lesson_id
  WHERE ll.lexeme_id = c.lexeme_id AND l.course_id = $3
    AND l.purpose <> 'assessment_bank' AND l.status = 'published')`;
const REVIEW_SCOPE = `c.user_id = $1 AND c.language_code = $2 AND ($3::uuid IS NULL OR ${IN_COURSE})`;
const IN_TOPIC = `($4::uuid IS NULL OR EXISTS (SELECT 1 FROM learning.learning_topic_lexemes tl
  WHERE tl.lexeme_id = c.lexeme_id AND tl.topic_id = $4))`;
const MATCHES_STATE = `CASE $5::text WHEN 'new' THEN c.version = 1 WHEN 'all' THEN true ELSE c.due_at <= now() END`;

// SRS must be enabled for the language and, when a course is given, not disabled by its flags.
// Returns undefined for an unknown course; enrolled/srsEnabled tell the service which error to raise.
export async function getAccess(params = {}, db = getPool()) {
  const { userId, languageCode, courseId = null } = params;
  const {
    rows: [access],
  } = await db.query(
    `SELECT
      (lang.enabled AND lang.capabilities->'features'->>'srs' = 'true'
        AND ($3::uuid IS NULL OR COALESCE(c.feature_flags->>'srs', 'true') = 'true')) AS "srsEnabled",
      ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM learning.learning_enrollments e
        WHERE e.user_id = $1 AND e.course_id = c.id)) AS enrolled
    FROM learning.learning_languages lang
    LEFT JOIN learning.learning_courses c ON c.id = $3::uuid AND c.language_code = lang.code
    WHERE lang.code = $2 AND ($3::uuid IS NULL OR c.id IS NOT NULL)`,
    [userId, languageCode, courseId],
  );
  return access;
}

export async function listDueCards(params = {}, db = getPool()) {
  const { userId, languageCode, courseId = null, topicId = null, state = 'due', limit } = params;
  const { rows } = await db.query(
    `SELECT ${CARD_COLUMNS}
    FROM learning.learning_review_cards c
    WHERE ${REVIEW_SCOPE} AND ${IN_TOPIC} AND (${MATCHES_STATE})
    ORDER BY c.due_at, c.id LIMIT $6`,
    [userId, languageCode, courseId, topicId, state, limit],
  );
  return rows;
}

export async function getReviewSchedule(params = {}, db = getPool()) {
  const { userId, languageCode, courseId = null, topicId = null, state = null, limit } = params;
  const args = [userId, languageCode, courseId, topicId, state];
  const {
    rows: [summary],
  } = await db.query(
    `WITH scoped AS (
      SELECT c.due_at, ${IN_TOPIC} AS in_topic, (${MATCHES_STATE}) AS matches_state
      FROM learning.learning_review_cards c WHERE ${REVIEW_SCOPE}
    ), clock AS (
      SELECT coalesce((SELECT z.name FROM learning.learning_users u
        JOIN pg_timezone_names z ON z.name = u.timezone WHERE u.id = $1), 'UTC') AS zone
    ), days AS (
      SELECT (now() AT TIME ZONE zone)::date + n AS day, zone
      FROM clock CROSS JOIN generate_series(0, 6) n
    ), daily AS (
      SELECT days.day, count(c.due_at)::int AS count
      FROM days LEFT JOIN scoped c ON c.in_topic
        AND c.due_at < (days.day + 1)::timestamp AT TIME ZONE days.zone
        AND (days.day = (now() AT TIME ZONE days.zone)::date
          OR c.due_at >= days.day::timestamp AT TIME ZONE days.zone)
      GROUP BY days.day
    )
    SELECT count(*) FILTER (WHERE in_topic AND due_at <= now())::int AS "dueCount",
      count(*) FILTER (WHERE in_topic AND matches_state)::int AS "matchingCount",
      count(*)::int AS "savedCount", min(due_at) FILTER (WHERE in_topic) AS "nextDueAt",
      (SELECT jsonb_agg(jsonb_build_object('date', to_char(day, 'YYYY-MM-DD'), 'count', count) ORDER BY day)
       FROM daily) AS "dailyCounts"
    FROM scoped`,
    args,
  );
  if (limit === 0) return { ...summary, cards: [] };
  const { rows: cards } = await db.query(
    `SELECT ${CARD_COLUMNS}
    FROM learning.learning_review_cards c
    WHERE ${REVIEW_SCOPE} AND ${IN_TOPIC} AND ($5::text IS NULL OR (${MATCHES_STATE}))
    ORDER BY c.due_at, c.id LIMIT $6`,
    [...args, limit],
  );
  return { ...summary, cards };
}

export async function getFilterOptions({ userId, languageCode }, db = getPool()) {
  const { rows: courses } = await db.query(
    `SELECT c.id, c.title FROM learning.learning_courses c
     JOIN learning.learning_enrollments e ON e.course_id = c.id AND e.user_id = $1
     WHERE c.language_code = $2 AND c.status = 'published'
       AND coalesce(c.feature_flags->>'srs', 'true') = 'true'
     ORDER BY c.title, c.id LIMIT 100`,
    [userId, languageCode],
  );
  const { rows: topics } = await db.query(
    `SELECT t.id, t.title FROM learning.learning_topics t
     JOIN learning.learning_content_imports i ON i.id = t.import_id AND i.status = 'approved'
     WHERE t.language_code = $2 AND t.status = 'published'
       AND EXISTS (SELECT 1 FROM learning.learning_topic_lexemes tl
         JOIN learning.learning_review_cards c ON c.lexeme_id = tl.lexeme_id AND c.user_id = $1
         WHERE tl.topic_id = t.id)
     ORDER BY t.title, t.id LIMIT 100`,
    [userId, languageCode],
  );
  return { courses, topics };
}

// Call inside a transaction: the row stays locked until commit.
export async function lockCard(params = {}, db = getPool()) {
  const { userId, cardId } = params;
  const {
    rows: [card],
  } = await db.query(
    `SELECT c.id, c.lexeme_id AS "lexemeId", c.language_code AS "languageCode",
      c.ease_factor::float8 AS "easeFactor", c.interval_days AS "intervalDays", c.repetitions,
      c.wrong_count AS "wrongCount", c.correct_streak AS "correctStreak", c.version, now() AS now
    FROM learning.learning_review_cards c
    WHERE c.id = $1 AND c.user_id = $2 FOR UPDATE`,
    [cardId, userId],
  );
  return card;
}

export async function findReviewEvent(params = {}, db = getPool()) {
  const { userId, clientRequestId } = params;
  const {
    rows: [event],
  } = await db.query(
    `SELECT payload_hash AS "payloadHash", result
    FROM learning.learning_review_events WHERE user_id = $1 AND client_request_id = $2`,
    [userId, clientRequestId],
  );
  return event;
}

export async function lexemeInCourse(params = {}, db = getPool()) {
  const { lexemeId, courseId } = params;
  const { rows } = await db.query(
    `SELECT 1 FROM learning.learning_lesson_lexemes ll
    JOIN learning.learning_lessons l ON l.id = ll.lesson_id
    WHERE ll.lexeme_id = $1 AND l.course_id = $2
      AND l.purpose <> 'assessment_bank' AND l.status = 'published' LIMIT 1`,
    [lexemeId, courseId],
  );
  return rows.length > 0;
}

// Writes the event against the version being replaced, then bumps the card version.
export async function submitReview(params = {}, db = getPool()) {
  const { userId, card, next, courseId = null, clientRequestId, payloadHash, quality } = params;
  const {
    rows: [updated],
  } = await db.query(
    `UPDATE learning.learning_review_cards c SET
      ease_factor = $3, interval_days = $4, repetitions = $5, wrong_count = $6, correct_streak = $7,
      due_at = $8, version = version + 1
    WHERE c.id = $1 AND c.user_id = $2 AND c.version = $9
    RETURNING ${CARD_COLUMNS}`,
    [
      card.id,
      userId,
      next.easeFactor,
      next.intervalDays,
      next.repetitions,
      next.wrongCount,
      next.correctStreak,
      next.dueAt,
      card.version,
    ],
  );
  await db.query(
    `INSERT INTO learning.learning_review_events
      (card_id, user_id, course_id, client_request_id, payload_hash, card_version, quality, result, reviewed_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [card.id, userId, courseId, clientRequestId, payloadHash, card.version, quality, JSON.stringify(updated), card.now],
  );
  return updated;
}

export async function getTopic(params = {}, db = getPool()) {
  const { topicId } = params;
  const {
    rows: [topic],
  } = await db.query(
    `SELECT t.id, t.language_code AS "languageCode"
    FROM learning.learning_topics t
    JOIN learning.learning_content_imports i ON i.id = t.import_id AND i.status = 'approved'
    WHERE t.id = $1 AND t.status = 'published'`,
    [topicId],
  );
  return topic;
}

// Keeps the schedule of cards the user already has.
export async function addCardsFromTopic(params = {}, db = getPool()) {
  const { userId, topicId } = params;
  const {
    rows: [counts],
  } = await db.query(
    `WITH words AS (
      SELECT tl.lexeme_id, tl.language_code FROM learning.learning_topic_lexemes tl
      JOIN learning.learning_lexemes l ON l.id = tl.lexeme_id
      JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
      WHERE tl.topic_id = $2
    ), added AS (
      INSERT INTO learning.learning_review_cards (user_id, lexeme_id, language_code)
      SELECT $1, lexeme_id, language_code FROM words
      ON CONFLICT (user_id, lexeme_id) DO NOTHING RETURNING 1
    )
    SELECT (SELECT count(*) FROM added)::int AS "addedCount",
      ((SELECT count(*) FROM words) - (SELECT count(*) FROM added))::int AS "existingCount"`,
    [userId, topicId],
  );
  return counts;
}

// Meanings are shown in the learner's explanation locale (Vietnamese by default).
export async function getExplanationLocale(params = {}, db = getPool()) {
  const { userId } = params;
  const {
    rows: [user],
  } = await db.query(`SELECT explanation_locale AS locale FROM learning.learning_users WHERE id = $1`, [userId]);
  return user?.locale ?? 'vi';
}

// Newest cards first. The cursor is the id of the last card of the previous page.
export async function listCards(params = {}, db = getPool()) {
  const { userId, languageCode, courseId = null, state = null, after = null, limit } = params;
  const { rows } = await db.query(
    `SELECT ${CARD_COLUMNS}
    FROM learning.learning_review_cards c
    WHERE c.user_id = $1 AND c.language_code = $2 AND ($3::uuid IS NULL OR ${IN_COURSE})
      AND ${state ? CARD_STATES[state] : 'true'}
      AND ($4::uuid IS NULL OR (c.created_at, c.id) <
        (SELECT p.created_at, p.id FROM learning.learning_review_cards p WHERE p.id = $4::uuid AND p.user_id = $1))
    ORDER BY c.created_at DESC, c.id DESC LIMIT $5`,
    [userId, languageCode, courseId, after, limit + 1],
  );
  return rows;
}

// An approved word whose language is enabled; undefined otherwise.
export async function getLexemeLanguage(params = {}, db = getPool()) {
  const { lexemeId } = params;
  const {
    rows: [lexeme],
  } = await db.query(
    `SELECT l.id, l.language_code AS "languageCode"
    FROM learning.learning_lexemes l
    JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
    WHERE l.id = $1`,
    [lexemeId],
  );
  return lexeme;
}

// Adding a word that already has a card returns that card and keeps its schedule.
export async function addCard(params = {}, db = getPool()) {
  const { userId, lexemeId, languageCode } = params;
  const {
    rows: [inserted],
  } = await db.query(
    `INSERT INTO learning.learning_review_cards AS c (user_id, lexeme_id, language_code)
    VALUES ($1, $2, $3) ON CONFLICT (user_id, lexeme_id) DO NOTHING RETURNING ${CARD_COLUMNS}`,
    [userId, lexemeId, languageCode],
  );
  if (inserted) return { card: inserted, created: true };
  const {
    rows: [existing],
  } = await db.query(
    `SELECT ${CARD_COLUMNS} FROM learning.learning_review_cards c WHERE c.user_id = $1 AND c.lexeme_id = $2`,
    [userId, lexemeId],
  );
  return { card: existing, created: false };
}

// Its review events go with it (ON DELETE CASCADE). Returns false when the card is not the user's.
export async function deleteCard(params = {}, db = getPool()) {
  const { userId, cardId } = params;
  const { rows } = await db.query(
    `DELETE FROM learning.learning_review_cards WHERE id = $1 AND user_id = $2 RETURNING id`,
    [cardId, userId],
  );
  return rows.length > 0;
}
