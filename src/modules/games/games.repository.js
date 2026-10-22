import { getPool } from '../../database/pool.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async startSession(params = {}) {
      const { userId, courseId, requestId, mode, topicId, languageCode, questions, durationSeconds } = params;
      if (questions) {
        const {
          rows: [session],
        } = await db.query(
          `INSERT INTO learning.learning_game_sessions
            (user_id, course_id, language_code, topic_id, mode, client_request_id, question_snapshot, started_at, expires_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp(), clock_timestamp() + $8 * interval '1 second')
          RETURNING id`,
          [
            userId,
            courseId,
            languageCode,
            topicId,
            mode === 'quiz' ? 'quick_quiz' : mode,
            requestId,
            JSON.stringify(questions),
            durationSeconds,
          ],
        );
        return session.id;
      }
      // getSession locks the user first; concurrent starts with the same key serialize.
      const {
        rows: [existing],
      } = await db.query(
        `SELECT id, course_id AS "courseId", mode
        FROM learning.learning_game_sessions WHERE user_id = $1 AND client_request_id = $2`,
        [userId, requestId],
      );
      if (existing) return { existing };
      // Select only reviewed words taught in published course lessons, within one published topic.
      // A later translation has its own approval gate. Prefer Vietnamese, then English.
      const { rows: words } = await db.query(
        `WITH eligible AS (
          SELECT DISTINCT t.id AS "topicId", x.id, x.text, m.gloss
          FROM learning.learning_topics t
          JOIN learning.learning_topic_lexemes tl ON tl.topic_id = t.id
          JOIN learning.learning_lexemes x ON x.id = tl.lexeme_id
          CROSS JOIN LATERAL (SELECT meaning.gloss FROM learning.learning_meanings meaning
            WHERE meaning.lexeme_id = x.id AND meaning.locale IN ('vi', 'en')
              AND length(btrim(meaning.gloss)) BETWEEN 1 AND 1000
              AND (meaning.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports mi
                WHERE mi.id = meaning.import_id AND mi.status = 'approved'))
            ORDER BY (meaning.locale = 'vi') DESC, meaning.sense_index, meaning.id LIMIT 1) m
          WHERE t.status = 'published' AND length(btrim(x.text)) BETWEEN 1 AND 2000
            AND (t.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports ti
              WHERE ti.id = t.import_id AND ti.status = 'approved'))
            AND (x.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports xi
              WHERE xi.id = x.import_id AND xi.status = 'approved'))
            AND EXISTS (SELECT 1 FROM learning.learning_lesson_lexemes ll
              JOIN learning.learning_lessons l ON l.id = ll.lesson_id
              WHERE ll.lexeme_id = x.id AND l.course_id = $1 AND l.status = 'published'
                AND l.purpose <> 'assessment_bank'
                AND (l.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports li
                  WHERE li.id = l.import_id AND li.status = 'approved')))
        ), prompts AS (
          SELECT DISTINCT ON ("topicId", lower(btrim(text))) "topicId", id, text, gloss
          FROM eligible ORDER BY "topicId", lower(btrim(text)), id
        ), distinct_words AS (
          SELECT DISTINCT ON ("topicId", lower(btrim(gloss))) "topicId", id, text, gloss
          FROM prompts ORDER BY "topicId", lower(btrim(gloss)), id
        ) SELECT "topicId", id, text, gloss FROM distinct_words
        WHERE "topicId" = (SELECT "topicId" FROM distinct_words GROUP BY "topicId"
          HAVING count(*) >= 2 ORDER BY random() LIMIT 1)
        ORDER BY random() LIMIT 10`,
        [courseId],
      );
      return { words };
    },

    async getSession(params = {}) {
      const { userId, sessionId, courseId, requestId } = params;
      // All game operations acquire locks in this order. The user lock also protects request IDs
      // shared across sessions; the session lock protects the first answer and finish/answer races.
      const { rows: users } = await db.query(
        `SELECT id FROM learning.learning_users
        WHERE id = $1 AND status = 'active' FOR UPDATE`,
        [userId],
      );
      if (!users.length) return undefined;
      let session;
      if (sessionId) {
        const { rows } = await db.query(
          `SELECT id, course_id AS "courseId", mode, status,
            expires_at AS "expiresAt", score, question_snapshot AS questions, answers
          FROM learning.learning_game_sessions WHERE id = $1 AND user_id = $2 FOR UPDATE`,
          [sessionId, userId],
        );
        [session] = rows;
        if (!session) return undefined;
      }
      const {
        rows: [access],
      } = await db.query(
        `SELECT true AS available, c.language_code AS "languageCode",
          EXISTS (SELECT 1 FROM learning.learning_enrollments e WHERE e.user_id = $1 AND e.course_id = c.id) AS enrolled,
          (lang.enabled AND lang.capabilities->'features'->>'games' = 'true'
            AND COALESCE(c.feature_flags->>'games', 'true') = 'true') AS "gamesEnabled"
        FROM learning.learning_courses c JOIN learning.learning_languages lang ON lang.code = c.language_code
        WHERE c.id = $2 AND c.status = 'published'
          AND (c.import_id IS NULL OR EXISTS (SELECT 1 FROM learning.learning_content_imports ci
            WHERE ci.id = c.import_id AND ci.status = 'approved'))`,
        [userId, session?.courseId ?? courseId],
      );
      if (!session) return access;
      let previousRequest;
      if (requestId) {
        const { rows } = await db.query(
          `SELECT payload_hash AS "payloadHash", response
          FROM learning.learning_requests WHERE user_id = $1 AND scope = 'games.answer' AND client_request_id = $2`,
          [userId, requestId],
        );
        [previousRequest] = rows;
      }
      return { ...session, ...access, previousRequest };
    },

    async submitAnswer(params = {}) {
      const { userId, sessionId, requestId, payloadHash, questionId, selectedId, correct, result } = params;
      // Check the real server clock after locks have been acquired, rather than transaction now().
      const { rows } = await db.query(
        `UPDATE learning.learning_game_sessions SET
          answers = answers || jsonb_build_array(jsonb_build_object('questionId', $3::text,
            'selectedId', $4::text, 'correct', $5::boolean, 'receivedAt', clock_timestamp())),
          status = CASE WHEN jsonb_array_length(answers) + 1 = jsonb_array_length(question_snapshot)
            THEN 'completed' ELSE 'in_progress' END,
          score = CASE WHEN jsonb_array_length(answers) + 1 = jsonb_array_length(question_snapshot) THEN $6::int ELSE NULL END,
          finished_at = CASE WHEN jsonb_array_length(answers) + 1 = jsonb_array_length(question_snapshot)
            THEN clock_timestamp() ELSE NULL END
        WHERE id = $1 AND user_id = $2 AND status = 'in_progress' AND expires_at > clock_timestamp()
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(answers) a WHERE a->>'questionId' = $3)
        RETURNING id`,
        [sessionId, userId, questionId, selectedId, correct, result.score],
      );
      if (!rows.length) return false;
      await db.query(
        `INSERT INTO learning.learning_requests (user_id, scope, client_request_id, payload_hash, response)
        VALUES ($1, 'games.answer', $2, $3, $4)`,
        [userId, requestId, payloadHash, JSON.stringify(result)],
      );
      return true;
    },

    async finishSession(params = {}) {
      const { userId, sessionId, expireOnly = false } = params;
      const {
        rows: [session],
      } = await db.query(
        `UPDATE learning.learning_game_sessions SET
          status = CASE WHEN expires_at <= clock_timestamp() THEN 'expired' ELSE 'completed' END,
          finished_at = clock_timestamp(),
          score = round(100.0 * (SELECT count(*) FROM jsonb_array_elements(answers) a
            WHERE a->>'correct' = 'true') / greatest(1, jsonb_array_length(question_snapshot)))::int
        WHERE id = $1 AND user_id = $2 AND status = 'in_progress'
          AND (NOT $3::boolean OR expires_at <= clock_timestamp())
        RETURNING status, score`,
        [sessionId, userId, expireOnly],
      );
      return session;
    },
  };
}
