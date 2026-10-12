import { getPool } from '../../database/pool.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
const SESSION_COLUMNS = `s.id, s.course_id AS "courseId",
  CASE WHEN s.ended_at IS NULL THEN 'active' ELSE 'ended' END AS status,
  s.started_at AS "startedAt", s.active_seconds AS "activeSeconds"`;

export function createRepository(db = getPool()) {
  return {
    // Undefined when the course is unknown or still a draft.
    async getCourseAccess(params = {}) {
      const { userId, courseId } = params;
      const { rows: [access] } = await db.query(`SELECT EXISTS (SELECT 1 FROM learning.learning_enrollments e
          WHERE e.user_id = $1 AND e.course_id = c.id) AS enrolled
        FROM learning.learning_courses c WHERE c.id = $2 AND c.status <> 'draft'`, [userId, courseId]);
      return access;
    },

    // Lessons are counted by stable_key, so progress on an older revision still counts
    // while the lesson itself is published. Supplementary lessons and assessment banks are excluded.
    async getCourseProgress(params = {}) {
      const { userId, courseId } = params;
      const { rows: [progress] } = await db.query(`WITH published AS (
          SELECT DISTINCT stable_key FROM learning.learning_lessons
          WHERE course_id = $2 AND status = 'published' AND purpose = 'lesson'
        ), completed AS (
          SELECT DISTINCT l.stable_key FROM learning.learning_lesson_progress p
          JOIN learning.learning_lessons l ON l.id = p.lesson_id
          WHERE p.user_id = $1 AND p.course_id = $2 AND p.completed_at IS NOT NULL
            AND l.stable_key IN (SELECT stable_key FROM published)
        )
        SELECT (SELECT count(*) FROM completed)::int AS "completedLessons",
          (SELECT count(*) FROM published)::int AS "totalLessons"`, [userId, courseId]);
      return progress;
    },

    // Undefined for drafts and assessment banks; archived lessons keep their history.
    async getLessonProgress(params = {}) {
      const { userId, lessonId } = params;
      const { rows: [lesson] } = await db.query(`SELECT l.id, l.course_id AS "courseId",
          EXISTS (SELECT 1 FROM learning.learning_enrollments e WHERE e.user_id = $1 AND e.course_id = l.course_id) AS enrolled
        FROM learning.learning_lessons l
        WHERE l.id = $2 AND l.status <> 'draft' AND l.purpose <> 'assessment_bank'`, [userId, lessonId]);
      if (!lesson) return undefined;
      const { rows: [progress] } = await db.query(`SELECT completed_at AS "completedAt", attempt_count AS "attemptCount",
          best_correct AS "bestCorrect", total_items AS "totalItems"
        FROM learning.learning_lesson_progress WHERE user_id = $1 AND lesson_id = $2`, [userId, lessonId]);
      return { ...lesson, progress };
    },

    // [from, to) in the learner's time zone. A session crossing a boundary counts the
    // share of its active time that falls inside the range.
    async getStats(params = {}) {
      const { userId, courseId = null, from, to, timezone } = params;
      const { rows: [stats] } = await db.query(`WITH bounds AS (
          SELECT ($3::date::timestamp AT TIME ZONE $5) AS lo, ($4::date::timestamp AT TIME ZONE $5) AS hi
        ), sessions AS (
          SELECT s.active_seconds, s.started_at, coalesce(s.ended_at, s.last_heartbeat_at) AS finished_at
          FROM learning.learning_study_sessions s, bounds b
          WHERE s.user_id = $1 AND ($2::uuid IS NULL OR s.course_id = $2)
            AND s.started_at < b.hi AND coalesce(s.ended_at, s.last_heartbeat_at) >= b.lo
        ), runs AS (
          SELECT a.correct_items AS correct, a.total_items AS total
          FROM learning.learning_attempts a, bounds b
          WHERE a.user_id = $1 AND ($2::uuid IS NULL OR a.course_id = $2)
            AND a.submitted_at >= b.lo AND a.submitted_at < b.hi
          UNION ALL
          -- Mobile runs: first answers only, so retries are not counted twice.
          SELECT count(*) FILTER (WHERE pa.is_correct), count(*)
          FROM learning.learning_practice_answers pa
          JOIN learning.learning_practice_sessions ps ON ps.id = pa.session_id, bounds b
          WHERE ps.user_id = $1 AND ($2::uuid IS NULL OR ps.course_id = $2) AND pa.retry_of_answer_id IS NULL
            AND pa.answered_at >= b.lo AND pa.answered_at < b.hi
        )
        SELECT
          coalesce(round((SELECT sum(CASE WHEN finished_at <= started_at THEN active_seconds ELSE active_seconds
            * extract(epoch FROM least(finished_at, b.hi) - greatest(started_at, b.lo))
            / extract(epoch FROM finished_at - started_at) END) FROM sessions)), 0)::int AS "activeSeconds",
          (SELECT count(*) FROM learning.learning_lesson_progress p
            WHERE p.user_id = $1 AND ($2::uuid IS NULL OR p.course_id = $2)
              AND p.completed_at >= b.lo AND p.completed_at < b.hi)::int AS "completedLessons",
          (SELECT count(DISTINCT c.lexeme_id) FROM learning.learning_review_events e
            JOIN learning.learning_review_cards c ON c.id = e.card_id
            WHERE e.user_id = $1 AND ($2::uuid IS NULL OR e.course_id = $2)
              AND e.reviewed_at >= b.lo AND e.reviewed_at < b.hi)::int AS "reviewedLexemes",
          (SELECT sum(correct)::float8 / nullif(sum(total), 0) FROM runs) AS accuracy
        FROM bounds b`, [userId, courseId, from, to, timezone]);
      return stats;
    },

    // Serializes session changes for one user (one active session per user).
    async lockUser(params = {}) {
      const { userId } = params;
      await db.query('SELECT 1 FROM learning.learning_users WHERE id = $1 FOR UPDATE', [userId]);
    },

    // Returns the stored response when this request was already handled, or { conflict: true }
    // when the id was used with another payload. Undefined means the request is new.
    async claimRequest(params = {}) {
      const { userId, scope, clientRequestId, payloadHash } = params;
      const { rows: [inserted] } = await db.query(`INSERT INTO learning.learning_requests
          (user_id, scope, client_request_id, payload_hash) VALUES ($1, $2, $3, $4)
        ON CONFLICT DO NOTHING RETURNING 1`, [userId, scope, clientRequestId, payloadHash]);
      if (inserted) return undefined;
      const { rows: [request] } = await db.query(`SELECT payload_hash AS "payloadHash", response
        FROM learning.learning_requests WHERE user_id = $1 AND scope = $2 AND client_request_id = $3 FOR UPDATE`,
      [userId, scope, clientRequestId]);
      return request.payloadHash === payloadHash ? { response: request.response } : { conflict: true };
    },

    async saveResponse(params = {}) {
      const { userId, scope, clientRequestId, response } = params;
      await db.query(`UPDATE learning.learning_requests SET response = $4
        WHERE user_id = $1 AND scope = $2 AND client_request_id = $3`, [userId, scope, clientRequestId, JSON.stringify(response)]);
    },

    // Closes the user's open session at its last heartbeat; time after it was never confirmed.
    async closeActiveSession(params = {}) {
      const { userId } = params;
      await db.query(`UPDATE learning.learning_study_sessions SET ended_at = last_heartbeat_at
        WHERE user_id = $1 AND ended_at IS NULL`, [userId]);
    },

    async createSession(params = {}) {
      const { userId, courseId, resourceKind } = params;
      const { rows: [session] } = await db.query(`INSERT INTO learning.learning_study_sessions AS s (user_id, course_id, resource_kind)
        VALUES ($1, $2, $3) RETURNING ${SESSION_COLUMNS}`, [userId, courseId, resourceKind]);
      return session;
    },

    async lockSession(params = {}) {
      const { userId, sessionId } = params;
      const { rows: [session] } = await db.query(`SELECT ${SESSION_COLUMNS},
          extract(epoch FROM now() - s.last_heartbeat_at)::float8 AS "idleSeconds"
        FROM learning.learning_study_sessions s WHERE s.id = $1 AND s.user_id = $2 FOR UPDATE`, [sessionId, userId]);
      return session;
    },

    async recordHeartbeat(params = {}) {
      const { sessionId, creditedSeconds } = params;
      const { rows: [session] } = await db.query(`UPDATE learning.learning_study_sessions s
        SET last_heartbeat_at = now(), active_seconds = active_seconds + $2
        WHERE s.id = $1 RETURNING ${SESSION_COLUMNS}`, [sessionId, creditedSeconds]);
      return session;
    },

    async endSession(params = {}) {
      const { sessionId, atLastHeartbeat } = params;
      const { rows: [session] } = await db.query(`UPDATE learning.learning_study_sessions s
        SET ended_at = CASE WHEN $2 THEN last_heartbeat_at ELSE now() END
        WHERE s.id = $1 RETURNING ${SESSION_COLUMNS}`, [sessionId, atLastHeartbeat]);
      return session;
    },
  };
}
