import { getPool } from '../../database/pool.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async listLessonExercises(params = {}) {
      const { rows } = await db.query(`SELECT e.id, e.lesson_id AS "lessonId", e.language_code AS "languageCode",
        e.type, e.skill, e.prompt, e.options, e.guidance, k.grading, k.explanation
        FROM learning.learning_exercises e LEFT JOIN learning.learning_exercise_keys k
          ON k.exercise_id = e.id AND $2::boolean
        WHERE e.lesson_id = $1 ORDER BY e.position`, [params.lessonId, params.includeKey === true]);
      return rows;
    },
    async getExercise(params = {}) {
      const { rows } = await db.query(`SELECT e.id, e.lesson_id AS "lessonId", e.language_code AS "languageCode",
        e.type, e.skill, e.prompt, e.options, e.guidance, k.grading, k.explanation
        FROM learning.learning_exercises e LEFT JOIN learning.learning_exercise_keys k
          ON k.exercise_id = e.id AND $2::boolean
        WHERE e.id = $1`, [params.exerciseId, params.includeKey === true]);
      return rows[0];
    },
    async submitAnswer(params = {}) {
      const { rows } = await db.query(`INSERT INTO learning.learning_practice_answers
        (session_id, lesson_id, exercise_id, retry_of_answer_id, client_request_id, payload_hash, answer, is_correct, feedback)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb) RETURNING id`,
      [params.sessionId, params.lessonId, params.exerciseId, params.retryOfAnswerId, params.requestId, params.payloadHash,
        JSON.stringify(params.value), params.feedback.correct, JSON.stringify(params.feedback)]);
      const answerId = rows[0].id;
      await db.query(`INSERT INTO learning.learning_activities
        (user_id, course_id, lesson_id, exercise_id, kind, source_id, client_request_id, metadata)
        VALUES ($1, $2, $3, $4, 'objective', $5, $6, $7::jsonb)`,
      [params.userId, params.courseId, params.lessonId, params.exerciseId, answerId, params.requestId,
        JSON.stringify({ skill: params.skill, correct: params.feedback.correct, firstAnswer: params.retryOfAnswerId === null })]);
      const progress = (await db.query(`SELECT s.status AS "sessionStatus", cardinality(s.exercise_ids) AS "totalCount",
        (SELECT count(*)::int FROM learning.learning_practice_answers a WHERE a.session_id=s.id AND a.retry_of_answer_id IS NULL) AS "answeredCount"
        FROM learning.learning_practice_sessions s WHERE s.id=$1`, [params.sessionId])).rows[0];
      return { answerId, sessionId: params.sessionId, exerciseId: params.exerciseId, ...params.feedback, ...progress };
    },
    async submitLessonAttempt(params = {}) {
      const { rows } = await db.query(`INSERT INTO learning.learning_attempts
        (user_id, course_id, lesson_id, content_version, kind, client_request_id, payload_hash, answers, result, correct_items, total_items)
        VALUES ($1, $2, $3, $4, 'lesson', $5, $6, $7::jsonb, $8::jsonb, $9, $10)
        RETURNING id AS "attemptId", correct_items AS "correctItems", total_items AS "totalItems", submitted_at AS "completedAt"`,
      [params.userId, params.courseId, params.lessonId, params.contentVersion, params.requestId, params.payloadHash,
        JSON.stringify(params.answers), JSON.stringify({ score: params.score }), params.correctItems, params.totalItems]);
      const response = { ...rows[0], score: params.score };
      await db.query(`INSERT INTO learning.learning_activities (user_id, course_id, lesson_id, kind, source_id, client_request_id, metadata)
        VALUES ($1, $2, $3, 'objective', $4, $5, $6::jsonb)`,
      [params.userId, params.courseId, params.lessonId, response.attemptId, params.requestId,
        JSON.stringify({ correctItems: params.correctItems, totalItems: params.totalItems, score: params.score })]);
      return response;
    },
    async getAttempt(params = {}) {
      const { rows } = await db.query(`SELECT id, lesson_id AS "lessonId", correct_items AS "correctItems", total_items AS "totalItems",
        round(100.0 * correct_items / total_items, 2)::double precision AS score, submitted_at AS "submittedAt"
        FROM learning.learning_attempts WHERE id=$1 AND user_id=$2 AND kind='lesson'`, [params.attemptId, params.userId]);
      return rows[0];
    },
    // Internal SQL operations used by the TODO services; no new HTTP endpoints.
    async getLessonAccess({ lessonId, userId, lock = false }) {
      const { rows } = await db.query(`SELECT l.id, l.course_id AS "courseId", l.language_code AS "languageCode", l.revision, l.status, l.purpose,
        c.status AS "courseStatus", c.feature_flags AS "featureFlags", lang.enabled AS "languageEnabled", lang.capabilities,
        u.status AS "userStatus", u.explanation_locale AS "explanationLocale",
        EXISTS(SELECT 1 FROM learning.learning_enrollments n WHERE n.user_id=$2 AND n.course_id=l.course_id) AS enrolled,
        NOT EXISTS(SELECT 1 FROM learning.learning_lesson_prerequisites p
          LEFT JOIN learning.learning_lesson_progress progress ON progress.lesson_id=p.prerequisite_id AND progress.user_id=$2
          WHERE p.lesson_id=l.id AND progress.completed_at IS NULL) AS "prerequisitesCompleted"
        FROM learning.learning_lessons l JOIN learning.learning_courses c ON c.id=l.course_id
        JOIN learning.learning_languages lang ON lang.code=l.language_code
        LEFT JOIN learning.learning_users u ON u.id=$2 WHERE l.id=$1
        ${lock ? 'FOR SHARE OF l, c, lang' : ''}`, [lessonId, userId]);
      return rows[0];
    },
    async getPracticeSession({ sessionId, userId }) {
      const { rows } = await db.query(`SELECT id, lesson_id AS "lessonId", content_version AS "contentVersion", exercise_ids AS "exerciseIds", status
        FROM learning.learning_practice_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE`, [sessionId, userId]);
      return rows[0];
    },
    async getAnswerHistory({ sessionId, exerciseId }) {
      const { rows } = await db.query(`SELECT id, retry_of_answer_id AS "retryOfAnswerId" FROM learning.learning_practice_answers
        WHERE session_id=$1 AND exercise_id=$2 ORDER BY answered_at, id`, [sessionId, exerciseId]);
      return rows;
    },
    async claimRequest({ userId, scope, requestId, payloadHash }) {
      await db.query(`INSERT INTO learning.learning_requests (user_id, scope, client_request_id, payload_hash)
        VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, scope, client_request_id) DO NOTHING`, [userId, scope, requestId, payloadHash]);
      const { rows } = await db.query(`SELECT payload_hash AS "payloadHash", response FROM learning.learning_requests
        WHERE user_id=$1 AND scope=$2 AND client_request_id=$3 FOR UPDATE`, [userId, scope, requestId]);
      return rows[0];
    },
    async saveRequestResponse({ userId, scope, requestId, response }) {
      await db.query(`UPDATE learning.learning_requests SET response=$4::jsonb
        WHERE user_id=$1 AND scope=$2 AND client_request_id=$3`, [userId, scope, requestId, JSON.stringify(response)]);
    },
  };
}
