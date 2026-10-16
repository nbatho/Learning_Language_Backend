import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

// Exercise columns; the answer key (k.*) is only joined when the query passes `$2 = true`.
const EXERCISE_FROM = `SELECT e.id, e.lesson_id AS "lessonId", e.language_code AS "languageCode",
  e.type, e.skill, e.prompt, e.options, e.guidance, k.grading, k.explanation
  FROM learning.learning_exercises e LEFT JOIN learning.learning_exercise_keys k
    ON k.exercise_id = e.id AND $2::boolean`;

export async function listLessonExercises(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `${EXERCISE_FROM}
    WHERE e.lesson_id = $1 ORDER BY e.position`,
    [params.lessonId, params.includeKey === true],
  );
  return rows;
}

export async function getExercise(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `${EXERCISE_FROM}
    WHERE e.id = $1`,
    [params.exerciseId, params.includeKey === true],
  );
  return rows[0];
}

// Saves one graded answer of a mobile session and returns it with the session progress.
export async function submitAnswer(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_practice_answers
    (session_id, lesson_id, exercise_id, retry_of_answer_id, client_request_id, payload_hash, answer, is_correct, feedback)
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb) RETURNING id`,
    [
      params.sessionId,
      params.lessonId,
      params.exerciseId,
      params.retryOfAnswerId,
      params.requestId,
      params.payloadHash,
      JSON.stringify(params.value),
      params.feedback.correct,
      JSON.stringify(params.feedback),
    ],
  );
  const answerId = rows[0].id;
  await recordActivity(
    {
      ...params,
      sourceId: answerId,
      metadata: { skill: params.skill, correct: params.feedback.correct, firstAnswer: params.retryOfAnswerId === null },
    },
    db,
  );
  const progress = await getSessionProgress(params.sessionId, db);
  return { answerId, sessionId: params.sessionId, exerciseId: params.exerciseId, ...params.feedback, ...progress };
}

// Saves a whole-lesson submission.
export async function submitLessonAttempt(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_attempts
    (user_id, course_id, lesson_id, content_version, kind, client_request_id, payload_hash, answers, result, correct_items, total_items)
    VALUES ($1, $2, $3, $4, 'lesson', $5, $6, $7::jsonb, $8::jsonb, $9, $10)
    RETURNING id AS "attemptId", correct_items AS "correctItems", total_items AS "totalItems", submitted_at AS "completedAt"`,
    [
      params.userId,
      params.courseId,
      params.lessonId,
      params.contentVersion,
      params.requestId,
      params.payloadHash,
      JSON.stringify(params.answers),
      JSON.stringify({ score: params.score }),
      params.correctItems,
      params.totalItems,
    ],
  );
  const response = { ...rows[0], score: params.score };
  await recordActivity(
    {
      userId: params.userId,
      courseId: params.courseId,
      lessonId: params.lessonId,
      sourceId: response.attemptId,
      requestId: params.requestId,
      metadata: { correctItems: params.correctItems, totalItems: params.totalItems, score: params.score },
    },
    db,
  );
  return response;
}

export async function getAttempt(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `SELECT id, lesson_id AS "lessonId", correct_items AS "correctItems", total_items AS "totalItems",
    round(100.0 * correct_items / total_items, 2)::double precision AS score, submitted_at AS "submittedAt"
    FROM learning.learning_attempts WHERE id=$1 AND user_id=$2 AND kind='lesson'`,
    [params.attemptId, params.userId],
  );
  return rows[0];
}

// Internal SQL operations; no HTTP endpoints of their own.

// Everything the service needs to decide whether the user may work on a lesson.
export async function getLessonAccess({ lessonId, userId, lock = false }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT l.id, l.course_id AS "courseId", l.language_code AS "languageCode", l.revision, l.status, l.purpose,
    c.status AS "courseStatus", c.feature_flags AS "featureFlags", lang.enabled AS "languageEnabled", lang.capabilities,
    u.status AS "userStatus", u.explanation_locale AS "explanationLocale",
    EXISTS(SELECT 1 FROM learning.learning_enrollments n WHERE n.user_id=$2 AND n.course_id=l.course_id) AS enrolled,
    NOT EXISTS(SELECT 1 FROM learning.learning_lesson_prerequisites p
      LEFT JOIN learning.learning_lesson_progress progress ON progress.lesson_id=p.prerequisite_id AND progress.user_id=$2
      WHERE p.lesson_id=l.id AND progress.completed_at IS NULL) AS "prerequisitesCompleted"
    FROM learning.learning_lessons l JOIN learning.learning_courses c ON c.id=l.course_id
    JOIN learning.learning_languages lang ON lang.code=l.language_code
    LEFT JOIN learning.learning_users u ON u.id=$2 WHERE l.id=$1
    ${lock ? 'FOR SHARE OF l, c, lang' : ''}`,
    [lessonId, userId],
  );
  return rows[0];
}

// Locks the session row until the transaction ends.
export async function getPracticeSession({ sessionId, userId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT id, lesson_id AS "lessonId", content_version AS "contentVersion", exercise_ids AS "exerciseIds", status
    FROM learning.learning_practice_sessions WHERE id=$1 AND user_id=$2 FOR UPDATE`,
    [sessionId, userId],
  );
  return rows[0];
}

export async function getAnswerHistory({ sessionId, exerciseId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT id, retry_of_answer_id AS "retryOfAnswerId" FROM learning.learning_practice_answers
    WHERE session_id=$1 AND exercise_id=$2 ORDER BY answered_at, id`,
    [sessionId, exerciseId],
  );
  return rows;
}

// Objective activity used by progress and stats; exerciseId is null for a whole-lesson attempt.
async function recordActivity({ userId, courseId, lessonId, exerciseId = null, sourceId, requestId, metadata }, db) {
  await db.query(
    `INSERT INTO learning.learning_activities
    (user_id, course_id, lesson_id, exercise_id, kind, source_id, client_request_id, metadata)
    VALUES ($1, $2, $3, $4, 'objective', $5, $6, $7::jsonb)`,
    [userId, courseId, lessonId, exerciseId, sourceId, requestId, JSON.stringify(metadata)],
  );
}

// First answers only: a retry does not move the session forward.
async function getSessionProgress(sessionId, db) {
  const { rows } = await db.query(
    `SELECT s.status AS "sessionStatus", cardinality(s.exercise_ids) AS "totalCount",
    (SELECT count(*)::int FROM learning.learning_practice_answers a WHERE a.session_id=s.id AND a.retry_of_answer_id IS NULL) AS "answeredCount"
    FROM learning.learning_practice_sessions s WHERE s.id=$1`,
    [sessionId],
  );
  return rows[0];
}
