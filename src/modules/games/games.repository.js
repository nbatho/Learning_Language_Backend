import { getPool } from '../../database/pool.js';

// Bind queries to the transaction client from the service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

// Một lượt chơi đã kết thúc (completed/expired) được ghi một lần vào learning_activities (kind 'game').
// Follows an UPDATE ... RETURNING in a CTE named `closed`; unique (user_id, kind, source_id) keeps it single.
const RECORD_ACTIVITY = `INSERT INTO learning.learning_activities
    (user_id, course_id, kind, source_id, client_request_id, metadata, occurred_at)
  SELECT user_id, course_id, 'game', id, md5('games.activity:' || id::text)::uuid,
    jsonb_build_object('mode', CASE WHEN mode = 'quick_quiz' THEN 'quiz' ELSE mode END,
      'status', status, 'score', score,
      'correctCount', (SELECT count(*) FROM jsonb_array_elements(answers) a WHERE a->>'correct' = 'true'),
      'questionCount', jsonb_array_length(question_snapshot)),
    finished_at
  FROM closed WHERE status <> 'in_progress'
  ON CONFLICT DO NOTHING`;
const CLOSED_COLUMNS = 'id, user_id, course_id, mode, status, score, finished_at, answers, question_snapshot';
// Unanswered questions count as wrong.
const SCORE_SQL = `round(100.0 * (SELECT count(*) FROM jsonb_array_elements(answers) a
  WHERE a->>'correct' = 'true') / greatest(1, jsonb_array_length(question_snapshot)))::int`;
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
      const { userId, sessionId, courseId } = params;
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

      return { ...session, ...access };
    },

    async submitAnswer(params = {}) {
      const { userId, sessionId, questionId, selectedId, correct, result } = params;
      // Check the real server clock after locks have been acquired, rather than transaction now().
      const { rows } = await db.query(
        `WITH closed AS (
          UPDATE learning.learning_game_sessions SET
            answers = answers || jsonb_build_array(jsonb_build_object('questionId', $3::text,
              'selectedId', $4::text, 'correct', $5::boolean, 'receivedAt', clock_timestamp())),
            status = CASE WHEN jsonb_array_length(answers) + 1 = jsonb_array_length(question_snapshot)
              THEN 'completed' ELSE 'in_progress' END,
            score = CASE WHEN jsonb_array_length(answers) + 1 = jsonb_array_length(question_snapshot) THEN $6::int ELSE NULL END,
            finished_at = CASE WHEN jsonb_array_length(answers) + 1 = jsonb_array_length(question_snapshot)
              THEN clock_timestamp() ELSE NULL END
          WHERE id = $1 AND user_id = $2 AND status = 'in_progress' AND expires_at > clock_timestamp()
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(answers) a WHERE a->>'questionId' = $3)
          RETURNING ${CLOSED_COLUMNS}
        ), activity AS (${RECORD_ACTIVITY})
        SELECT id FROM closed`,
        [sessionId, userId, questionId, selectedId, correct, result.score],
      );
      if (!rows.length) return false;

      return true;
    },

    async finishSession(params = {}) {
      const { userId, sessionId, expireOnly = false } = params;
      const {
        rows: [session],
      } = await db.query(
        `WITH closed AS (
          UPDATE learning.learning_game_sessions SET
            status = CASE WHEN expires_at <= clock_timestamp() THEN 'expired' ELSE 'completed' END,
            -- An expired game ended at its deadline, however late it is closed.
            finished_at = least(expires_at, clock_timestamp()),
            score = ${SCORE_SQL}
          WHERE id = $1 AND user_id = $2 AND status = 'in_progress'
            AND (NOT $3::boolean OR expires_at <= clock_timestamp())
          RETURNING ${CLOSED_COLUMNS}
        ), activity AS (${RECORD_ACTIVITY})
        SELECT status, score FROM closed`,
        [sessionId, userId, expireOnly],
      );
      return session;
    },

    // Chốt các phiên đã quá hạn mà người chơi bỏ dở (không còn request nào chạm vào).
    // userId null sweeps every user; SKIP LOCKED leaves sessions an answer is holding to that request.
    async expireSessions(params = {}) {
      const { userId = null, limit = 500 } = params;
      const { rows } = await db.query(
        `WITH due AS (
          SELECT id FROM learning.learning_game_sessions
          WHERE status = 'in_progress' AND expires_at <= clock_timestamp() AND ($1::uuid IS NULL OR user_id = $1)
          ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED
        ), closed AS (
          UPDATE learning.learning_game_sessions s SET status = 'expired', finished_at = s.expires_at,
            score = ${SCORE_SQL}
          FROM due WHERE s.id = due.id
          RETURNING s.id, s.user_id, s.course_id, s.mode, s.status, s.score, s.finished_at, s.answers, s.question_snapshot
        ), activity AS (${RECORD_ACTIVITY})
        SELECT count(*)::int AS expired FROM closed`,
        [userId, limit],
      );
      return rows[0].expired;
    },
  };
}
