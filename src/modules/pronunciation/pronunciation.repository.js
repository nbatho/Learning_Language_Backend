import { getPool } from '../../database/pool.js';

const TASK_COLUMNS = `t.id, e.lesson_id AS "lessonId", t.course_id AS "courseId", e.skill,
  t.reference_text AS text, NULLIF(btrim(t.sample_audio), '') AS "audioUrl"`;

const ATTEMPT_COLUMNS = `a.id, a.task_id AS "taskId", a.status,
  CASE WHEN a.status = 'completed' AND jsonb_typeof(a.metrics->'feedback') = 'string'
    THEN a.metrics->>'feedback' END AS feedback,
  CASE WHEN a.status = 'completed' AND jsonb_typeof(a.metrics->'score') = 'number'
    THEN (a.metrics->>'score')::double precision END AS score`;

export async function listTasks({ lessonId, skills, cursor, limit }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${TASK_COLUMNS}
    FROM learning.learning_pronunciation_tasks t JOIN learning.learning_exercises e ON e.id = t.exercise_id
    WHERE e.lesson_id = $1 AND e.skill = ANY($2::text[]) AND ($3::uuid IS NULL OR t.id > $3::uuid)
    ORDER BY t.id LIMIT $4`,
    [lessonId, skills, cursor, limit],
  );
  return rows;
}

export async function getTask({ taskId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${TASK_COLUMNS}
    FROM learning.learning_pronunciation_tasks t JOIN learning.learning_exercises e ON e.id = t.exercise_id
    WHERE t.id = $1`,
    [taskId],
  );
  return rows[0];
}

export async function lockRecording({ mediaId, userId }, db = getPool()) {
  const {
    rows: [recording],
  } = await db.query(
    `SELECT status, expires_at <= now() AS expired
    FROM learning.learning_media_objects
    WHERE id = $1 AND owner_id = $2 AND purpose = 'pronunciation'
    FOR UPDATE`,
    [mediaId, userId],
  );
  if (!recording) return undefined;
  const { rows } = await db.query(
    'SELECT 1 FROM learning.learning_pronunciation_attempts WHERE media_id = $1 LIMIT 1',
    [mediaId],
  );
  return { ...recording, used: rows.length > 0 };
}

export async function createAttempt(params, db = getPool()) {
  const { rows } = await db.query(
    `WITH a AS (
      INSERT INTO learning.learning_pronunciation_attempts
      (task_id, user_id, course_id, media_id, client_request_id, payload_hash)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING *
    )
    SELECT ${ATTEMPT_COLUMNS} FROM a`,
    [params.taskId, params.userId, params.courseId, params.mediaId, params.requestId, params.payloadHash],
  );
  return rows[0];
}

export async function getAttempt({ attemptId, userId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${ATTEMPT_COLUMNS}
    FROM learning.learning_pronunciation_attempts a WHERE a.id = $1 AND a.user_id = $2`,
    [attemptId, userId],
  );
  return rows[0];
}

export async function listAttempts({ userId, taskId, cursor, limit }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${ATTEMPT_COLUMNS}
    FROM learning.learning_pronunciation_attempts a
    WHERE a.user_id = $1 AND ($2::uuid IS NULL OR a.task_id = $2::uuid)
      AND ($3::uuid IS NULL OR (a.created_at, a.id) < (
        SELECT b.created_at, b.id FROM learning.learning_pronunciation_attempts b WHERE b.id = $3::uuid AND b.user_id = $1))
    ORDER BY a.created_at DESC, a.id DESC LIMIT $4`,
    [userId, taskId ?? null, cursor, limit],
  );
  return rows;
}
