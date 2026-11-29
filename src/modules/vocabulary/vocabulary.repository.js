import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

// SQL condition on alias `lang` (learning_languages): language is enabled and offers vocabulary.
const vocabularyEnabled = `lang.enabled AND lang.capabilities->'features'->>'vocabulary' = 'true'`;

export async function getLookupFeatures({ languageCode, courseId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT lang.capabilities, c.feature_flags AS "featureFlags"
      FROM learning.learning_languages lang
      LEFT JOIN learning.learning_courses c ON c.id = $2::uuid AND c.language_code = lang.code AND c.status = 'published'
      WHERE lang.enabled AND lang.code = $1 AND ($2::uuid IS NULL OR c.id IS NOT NULL)`,
    [languageCode, courseId],
  );
  return rows[0];
}

async function vocabularyLanguage(languageCode, db) {
  const {
    rows: [language],
  } = await db.query(
    `SELECT 1 FROM learning.learning_languages lang
    WHERE lang.code = $1 AND ${vocabularyEnabled}`,
    [languageCode],
  );
  return Boolean(language);
}

export async function searchLexemes(params = {}, db = getPool()) {
  const { languageCode, text, pronunciation = text, after = null, limit, locale } = params;
  if (!(await vocabularyLanguage(languageCode, db))) return undefined;
  // Rank: exact text, exact pronunciation, text prefix, pronunciation prefix, Vietnamese/English gloss.
  // The cursor keeps (rank, id); sort_text is re-read so the token stays short.
  // `pronunciation` is the search key for normalized_pronunciation (zh pinyin key); null skips that match.
  const prefix = (value) => `${value.replace(/[\\%_]/g, '\\$&')}%`;
  const { rows } = await db.query(
    `SELECT id, rank FROM (
      SELECT l.id, l.normalized_text AS sort_text, CASE
        WHEN l.normalized_text = $2 THEN 0 WHEN l.normalized_pronunciation = $7 THEN 1
        WHEN l.normalized_text LIKE $3 THEN 2 WHEN l.normalized_pronunciation LIKE $8 THEN 3
        ELSE 4 END AS rank
      FROM learning.learning_lexemes l
      JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
      WHERE l.language_code = $1 AND (l.normalized_text LIKE $3 OR l.normalized_pronunciation LIKE $8
        OR EXISTS (SELECT 1 FROM learning.learning_meanings m WHERE m.lexeme_id = l.id
          AND to_tsvector('simple', m.gloss) @@ plainto_tsquery('simple', $2)
          AND (m.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports mi
            WHERE mi.id = m.import_id AND mi.status = 'approved'))))) matches
    WHERE $4::int IS NULL OR (rank, sort_text, id) >
      ($4::int, (SELECT normalized_text FROM learning.learning_lexemes WHERE id = $5::uuid), $5::uuid)
    ORDER BY rank, sort_text, id LIMIT $6`,
    [
      languageCode,
      text,
      prefix(text),
      after?.rank ?? null,
      after?.id ?? null,
      limit + 1,
      pronunciation,
      pronunciation ? prefix(pronunciation) : null,
    ],
  );
  const page = rows.slice(0, limit);
  return {
    items: await getLexeme({ lexemeIds: page.map(({ id }) => id), locale }, db),
    next: rows.length > limit ? page.at(-1) : null,
  };
}

export async function getLexeme(params = {}, db = getPool()) {
  // Accepts one lexemeId (returns one DTO) or lexemeIds (returns DTOs in the given order).
  const { lexemeId, lexemeIds = [lexemeId], locale = 'vi' } = params;
  if (!lexemeIds.length) return [];
  const lexemes = await findApprovedLexemes(lexemeIds, db);
  const senses = await findApprovedMeanings(lexemeIds, db);
  const byId = new Map(
    lexemes.map((row) => [
      row.id,
      toLexeme(
        row,
        senses.filter((meaning) => meaning.lexemeId === row.id),
        locale,
      ),
    ]),
  );
  const items = lexemeIds.map((id) => byId.get(id.toLowerCase())).filter(Boolean);
  return params.lexemeIds ? items : items[0];
}

async function findApprovedLexemes(lexemeIds, db) {
  const { rows } = await db.query(
    `SELECT l.id, l.language_code AS "languageCode", l.text, l.pronunciation,
    l.pronunciation_type AS "pronunciationType", l.attributes
    FROM learning.learning_lexemes l
    JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
    JOIN learning.learning_languages lang ON lang.code = l.language_code AND ${vocabularyEnabled}
    WHERE l.id = ANY($1::uuid[])`,
    [lexemeIds],
  );
  return rows;
}

async function findApprovedMeanings(lexemeIds, db) {
  const { rows } = await db.query(
    `SELECT lexeme_id AS "lexemeId", locale,
    sense_index AS "senseIndex", gloss, part_of_speech AS "partOfSpeech"
    FROM learning.learning_meanings m WHERE lexeme_id = ANY($1::uuid[])
      AND (m.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports i
        WHERE i.id = m.import_id AND i.status = 'approved'))
    ORDER BY lexeme_id, locale, sense_index`,
    [lexemeIds],
  );
  return rows;
}

// Public DTO. Only meanings, example text/translation, traditional forms and audio leave the server.
function toLexeme({ attributes, ...lexeme }, senses, locale) {
  const locales = senses.map((meaning) => meaning.locale);
  // Prefer the learner's explanation locale, then Vietnamese, then any reviewed locale.
  const chosen = [locale, 'vi'].find((code) => locales.includes(code)) ?? locales[0];
  const meanings = senses
    .filter((meaning) => meaning.locale === chosen)
    .map(({ senseIndex, locale: senseLocale, partOfSpeech, gloss }) => ({
      senseIndex,
      locale: senseLocale,
      partOfSpeech: partOfSpeech ?? null,
      gloss,
      examples: [],
    }));
  attachExamples(meanings, attributes.examples, chosen);
  const audio = attributes.audioUrl ?? attributes.audioPath;
  // Traditional forms are stored for zh (CC-CEDICT); other languages return an empty list.
  const traditional = Array.isArray(attributes.traditional)
    ? attributes.traditional.filter((form) => typeof form === 'string' && form.trim()).slice(0, 20)
    : [];
  return {
    ...lexeme,
    traditional,
    meanings: meanings.map(({ examples: list, ...meaning }) =>
      list.length ? { ...meaning, examples: list } : meaning,
    ),
    audioUrl: typeof audio === 'string' && audio ? audio : null,
  };
}

// Puts each example under its sense (or the first sense); examples for another locale are skipped.
function attachExamples(meanings, examples, chosen) {
  if (!meanings.length || !Array.isArray(examples)) return;
  for (const example of examples) {
    const item = typeof example === 'string' ? { text: example } : example;
    if (typeof item?.text !== 'string' || !item.text.trim()) continue;
    if (item.explanationLocale && item.explanationLocale !== chosen) continue;
    const target = meanings.find((meaning) => meaning.senseIndex === item.senseIndex) ?? meanings[0];
    target.examples.push(item.translation ? `${item.text} — ${item.translation}` : item.text);
  }
}

export async function listTopics(params = {}, db = getPool()) {
  const { languageCode } = params;
  if (!(await vocabularyLanguage(languageCode, db))) return undefined;
  const { rows } = await db.query(
    `SELECT t.id, t.language_code AS "languageCode", t.title
    FROM learning.learning_topics t
    JOIN learning.learning_content_imports i ON i.id = t.import_id AND i.status = 'approved'
    WHERE t.language_code = $1 AND t.status = 'published'
    ORDER BY t.title, t.id`,
    [languageCode],
  );
  return rows;
}

export async function listTopicLexemes(params = {}, db = getPool()) {
  const { topicId, afterPosition = 0, limit, locale } = params;
  const {
    rows: [topic],
  } = await db.query(
    `SELECT t.id FROM learning.learning_topics t
    JOIN learning.learning_content_imports i ON i.id = t.import_id AND i.status = 'approved'
    JOIN learning.learning_languages lang ON lang.code = t.language_code AND ${vocabularyEnabled}
    WHERE t.id = $1 AND t.status = 'published'`,
    [topicId],
  );
  if (!topic) return undefined;
  const { rows } = await db.query(
    `SELECT tl.lexeme_id AS id, tl.position
    FROM learning.learning_topic_lexemes tl
    JOIN learning.learning_lexemes l ON l.id = tl.lexeme_id
    JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
    WHERE tl.topic_id = $1 AND tl.position > $2
    ORDER BY tl.position LIMIT $3`,
    [topicId, afterPosition, limit + 1],
  );
  const page = rows.slice(0, limit);
  return {
    items: await getLexeme({ lexemeIds: page.map(({ id }) => id), locale }, db),
    nextPosition: rows.length > limit ? page.at(-1).position : null,
  };
}

export async function listLessonLexemes(params = {}, db = getPool()) {
  const { lessonId, userId, locale } = params;
  // Same visibility as lessons.checkLessonAccess: published lesson in a published course of an enabled language.
  // Course flags override language flags only when both allow vocabulary (see feature-catalog.js).
  const {
    rows: [access],
  } = await db.query(
    `SELECT
      EXISTS (SELECT 1 FROM learning.learning_enrollments e
        WHERE e.user_id = $2 AND e.course_id = l.course_id) AS enrolled,
      (${vocabularyEnabled}
        AND COALESCE(c.feature_flags->>'vocabulary', 'true') = 'true') AS "vocabularyEnabled"
    FROM learning.learning_lessons l
    JOIN learning.learning_courses c ON c.id = l.course_id
    JOIN learning.learning_languages lang ON lang.code = l.language_code
    WHERE l.id = $1 AND l.status = 'published' AND l.purpose <> 'assessment_bank'
      AND c.status = 'published' AND lang.enabled`,
    [lessonId, userId],
  );
  if (!access) return undefined;
  if (!access.enrolled || !access.vocabularyEnabled) return { ...access, items: [] };
  const { rows } = await db.query(
    `SELECT ll.lexeme_id AS id
    FROM learning.learning_lesson_lexemes ll
    JOIN learning.learning_lexemes l ON l.id = ll.lexeme_id
    JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
    WHERE ll.lesson_id = $1
    ORDER BY ll.position LIMIT 100`,
    [lessonId],
  );
  return { ...access, items: await getLexeme({ lexemeIds: rows.map(({ id }) => id), locale }, db) };
}
