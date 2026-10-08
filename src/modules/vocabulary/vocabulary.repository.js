import { getPool } from '../../database/pool.js';
import { notImplemented } from '../../shared/errors/app-error.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async searchLexemes(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      const { languageCode, text, after = null, limit, locale } = params;
      const { rows: [language] } = await db.query(`SELECT 1 FROM learning.learning_languages
        WHERE code = $1 AND enabled AND capabilities->'features'->>'vocabulary' = 'true'`, [languageCode]);
      if (!language) return undefined;
      // Rank: exact text, exact pronunciation, text prefix, pronunciation prefix, Vietnamese/English gloss.
      // The cursor keeps (rank, id); sort_text is re-read so the token stays short.
      const prefix = `${text.replace(/[\\%_]/g, '\\$&')}%`;
      const { rows } = await db.query(`SELECT id, rank FROM (
          SELECT l.id, l.normalized_text AS sort_text, CASE
            WHEN l.normalized_text = $2 THEN 0 WHEN l.normalized_pronunciation = $2 THEN 1
            WHEN l.normalized_text LIKE $3 THEN 2 WHEN l.normalized_pronunciation LIKE $3 THEN 3
            ELSE 4 END AS rank
          FROM learning.learning_lexemes l
          JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
          WHERE l.language_code = $1 AND (l.normalized_text LIKE $3 OR l.normalized_pronunciation LIKE $3
            OR EXISTS (SELECT 1 FROM learning.learning_meanings m WHERE m.lexeme_id = l.id
              AND to_tsvector('simple', m.gloss) @@ plainto_tsquery('simple', $2)
              AND (m.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports mi
                WHERE mi.id = m.import_id AND mi.status = 'approved'))))) matches
        WHERE $4::int IS NULL OR (rank, sort_text, id) >
          ($4::int, (SELECT normalized_text FROM learning.learning_lexemes WHERE id = $5::uuid), $5::uuid)
        ORDER BY rank, sort_text, id LIMIT $6`,
      [languageCode, text, prefix, after?.rank ?? null, after?.id ?? null, limit + 1]);
      const page = rows.slice(0, limit);
      return {
        items: await this.getLexeme({ lexemeIds: page.map(({ id }) => id), locale }),
        next: rows.length > limit ? page.at(-1) : null,
      };
    },

    async getLexeme(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      // Accepts one lexemeId (returns one DTO) or lexemeIds (returns DTOs in the given order).
      const { lexemeId, lexemeIds = [lexemeId], locale = 'vi' } = params;
      if (!lexemeIds.length) return [];
      const { rows } = await db.query(`SELECT l.id, l.language_code AS "languageCode", l.text, l.pronunciation,
        l.pronunciation_type AS "pronunciationType", l.attributes
        FROM learning.learning_lexemes l
        JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
        JOIN learning.learning_languages lang ON lang.code = l.language_code
          AND lang.enabled AND lang.capabilities->'features'->>'vocabulary' = 'true'
        WHERE l.id = ANY($1::uuid[])`, [lexemeIds]);
      const { rows: meaningRows } = await db.query(`SELECT lexeme_id AS "lexemeId", locale,
        sense_index AS "senseIndex", gloss, part_of_speech AS "partOfSpeech"
        FROM learning.learning_meanings m WHERE lexeme_id = ANY($1::uuid[])
          AND (m.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports i
            WHERE i.id = m.import_id AND i.status = 'approved'))
        ORDER BY lexeme_id, locale, sense_index`, [lexemeIds]);
      const byId = new Map(rows.map(({ attributes, ...lexeme }) => {
        const senses = meaningRows.filter((meaning) => meaning.lexemeId === lexeme.id);
        const locales = senses.map((meaning) => meaning.locale);
        // Prefer the learner's explanation locale, then Vietnamese, then any reviewed locale.
        const chosen = [locale, 'vi'].find((code) => locales.includes(code)) ?? locales[0];
        const meanings = senses.filter((meaning) => meaning.locale === chosen)
          .map(({ senseIndex, locale: senseLocale, partOfSpeech, gloss }) => ({
            senseIndex, locale: senseLocale, partOfSpeech: partOfSpeech ?? null, gloss, examples: [] }));
        // Only public example text/translation leaves the server; other attributes stay internal.
        const examples = Array.isArray(attributes.examples) ? attributes.examples : [];
        for (const example of examples) {
          const item = typeof example === 'string' ? { text: example } : example;
          if (!meanings.length || typeof item?.text !== 'string' || !item.text.trim()) continue;
          if (item.explanationLocale && item.explanationLocale !== chosen) continue;
          const target = meanings.find((meaning) => meaning.senseIndex === item.senseIndex) ?? meanings[0];
          target.examples.push(item.translation ? `${item.text} — ${item.translation}` : item.text);
        }
        const audio = attributes.audioUrl ?? attributes.audioPath;
        // Traditional forms are stored for zh (CC-CEDICT); other languages return an empty list.
        const traditional = Array.isArray(attributes.traditional)
          ? attributes.traditional.filter((form) => typeof form === 'string' && form.trim()).slice(0, 20) : [];
        return [lexeme.id, { ...lexeme, traditional,
          meanings: meanings.map(({ examples: list, ...meaning }) => (list.length ? { ...meaning, examples: list } : meaning)),
          audioUrl: typeof audio === 'string' && audio ? audio : null }];
      }));
      const items = lexemeIds.map((id) => byId.get(id)).filter(Boolean);
      return params.lexemeIds ? items : items[0];
    },

    async listTopics(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      const { languageCode } = params;
      const { rows: [language] } = await db.query(`SELECT 1 FROM learning.learning_languages
        WHERE code = $1 AND enabled AND capabilities->'features'->>'vocabulary' = 'true'`, [languageCode]);
      if (!language) return undefined;
      const { rows } = await db.query(`SELECT t.id, t.language_code AS "languageCode", t.title
        FROM learning.learning_topics t
        JOIN learning.learning_content_imports i ON i.id = t.import_id AND i.status = 'approved'
        WHERE t.language_code = $1 AND t.status = 'published'
        ORDER BY t.title, t.id`, [languageCode]);
      return rows;
    },

    async listTopicLexemes(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      const { topicId, afterPosition = 0, limit, locale } = params;
      const { rows: [topic] } = await db.query(`SELECT t.id FROM learning.learning_topics t
        JOIN learning.learning_content_imports i ON i.id = t.import_id AND i.status = 'approved'
        JOIN learning.learning_languages lang ON lang.code = t.language_code
          AND lang.enabled AND lang.capabilities->'features'->>'vocabulary' = 'true'
        WHERE t.id = $1 AND t.status = 'published'`, [topicId]);
      if (!topic) return undefined;
      const { rows } = await db.query(`SELECT tl.lexeme_id AS id, tl.position
        FROM learning.learning_topic_lexemes tl
        JOIN learning.learning_lexemes l ON l.id = tl.lexeme_id
        JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
        WHERE tl.topic_id = $1 AND tl.position > $2
        ORDER BY tl.position LIMIT $3`, [topicId, afterPosition, limit + 1]);
      const page = rows.slice(0, limit);
      return {
        items: await this.getLexeme({ lexemeIds: page.map(({ id }) => id), locale }),
        nextPosition: rows.length > limit ? page.at(-1).position : null,
      };
    },

    async listLessonLexemes(params = {}) {
      // TODO: SQL tham số hóa với db; nhận transaction client từ service khi cần.
      const { lessonId, userId, locale } = params;
      // Course flags override language flags only when both allow vocabulary (see feature-catalog.js).
      const { rows: [access] } = await db.query(`SELECT
          EXISTS (SELECT 1 FROM learning.learning_enrollments e
            WHERE e.user_id = $2 AND e.course_id = l.course_id) AS enrolled,
          (lang.enabled AND lang.capabilities->'features'->>'vocabulary' = 'true'
            AND COALESCE(c.feature_flags->>'vocabulary', 'true') = 'true') AS "vocabularyEnabled"
        FROM learning.learning_lessons l
        JOIN learning.learning_courses c ON c.id = l.course_id
        JOIN learning.learning_languages lang ON lang.code = l.language_code
        WHERE l.id = $1 AND l.status = 'published' AND l.purpose <> 'assessment_bank'`, [lessonId, userId]);
      if (!access) return undefined;
      if (!access.enrolled || !access.vocabularyEnabled) return { ...access, items: [] };
      const { rows } = await db.query(`SELECT ll.lexeme_id AS id
        FROM learning.learning_lesson_lexemes ll
        JOIN learning.learning_lexemes l ON l.id = ll.lexeme_id
        JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
        WHERE ll.lesson_id = $1
        ORDER BY ll.position LIMIT 100`, [lessonId]);
      return { ...access, items: await this.getLexeme({ lexemeIds: rows.map(({ id }) => id), locale }) };
    },
  };
}
