import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

const MEDIA_COLUMNS = `id, status, storage_key AS "storageKey", content_type AS "contentType",
  size_bytes::integer AS "sizeBytes", duration_ms AS "durationMs", expires_at AS "expiresAt",
  expires_at <= clock_timestamp() AS expired`;

// Câu mẫu chỉ hiển thị khi thuộc import đã duyệt; quyền vào bài học do service kiểm tra.
const TASK_COLUMNS = `t.id, t.exercise_id AS "exerciseId", e.lesson_id AS "lessonId", t.course_id AS "courseId",
  t.language_code AS "languageCode", t.reference_text AS "referenceText", t.sample_audio AS "sampleAudioUrl"`;
const TASK_FROM = `FROM learning.learning_pronunciation_tasks t
  JOIN learning.learning_exercises e ON e.id = t.exercise_id
  JOIN learning.learning_content_imports i ON i.id = t.import_id AND i.status = 'approved'`;

const ATTEMPT_COLUMNS = `id, task_id AS "taskId", media_id AS "mediaId", status, transcript, metrics,
  word_feedback AS "wordFeedback", error_code AS "errorCode", payload_hash AS "payloadHash",
  created_at AS "createdAt", completed_at AS "completedAt"`;

// Serializes concurrent writes of one user (uploads, attempts) until the transaction ends.
export async function lockUser(params = {}, db = getPool()) {
  const { userId } = params;
  await db.query('SELECT 1 FROM learning.learning_users WHERE id = $1 FOR UPDATE', [userId]);
}

// Undefined when `afterId` is not an approved task of this lesson (invalid cursor).
export async function listTasks(params = {}, db = getPool()) {
  const { lessonId, afterId = null, limit } = params;
  if (afterId) {
    const {
      rows: [after],
    } = await db.query(`SELECT 1 ${TASK_FROM} WHERE t.id = $1 AND e.lesson_id = $2`, [afterId, lessonId]);
    if (!after) return undefined;
  }
  const { rows } = await db.query(
    `SELECT ${TASK_COLUMNS} ${TASK_FROM}
    WHERE e.lesson_id = $1
      AND ($2::uuid IS NULL OR (e.position, t.id) >
        (SELECT pe.position, pt.id FROM learning.learning_pronunciation_tasks pt
          JOIN learning.learning_exercises pe ON pe.id = pt.exercise_id WHERE pt.id = $2::uuid))
    ORDER BY e.position, t.id LIMIT $3`,
    [lessonId, afterId, limit + 1],
  );
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? items.at(-1).id : null };
}

export async function getTask(params = {}, db = getPool()) {
  const { taskId } = params;
  const {
    rows: [task],
  } = await db.query(`SELECT ${TASK_COLUMNS} ${TASK_FROM} WHERE t.id = $1`, [taskId]);
  return task ?? null;
}

export async function getAttemptByRequest(params = {}, db = getPool()) {
  const { userId, requestId } = params;
  const {
    rows: [attempt],
  } = await db.query(
    `SELECT ${ATTEMPT_COLUMNS} FROM learning.learning_pronunciation_attempts
    WHERE user_id = $1 AND client_request_id = $2`,
    [userId, requestId],
  );
  return attempt ?? null;
}

export async function isMediaUsed(params = {}, db = getPool()) {
  const { mediaId } = params;
  const {
    rows: [row],
  } = await db.query(
    'SELECT EXISTS (SELECT 1 FROM learning.learning_pronunciation_attempts WHERE media_id = $1) AS used',
    [mediaId],
  );
  return row.used;
}

// Lượt mới vào hàng đợi chấm với trạng thái mặc định 'pending'.
export async function insertAttempt(params = {}, db = getPool()) {
  const { taskId, userId, courseId, mediaId, requestId, payloadHash } = params;
  const {
    rows: [attempt],
  } = await db.query(
    `INSERT INTO learning.learning_pronunciation_attempts
      (task_id, user_id, course_id, media_id, client_request_id, payload_hash)
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING ${ATTEMPT_COLUMNS}`,
    [taskId, userId, courseId, mediaId, requestId, payloadHash],
  );
  return attempt;
}

export async function getAttempt(params = {}, db = getPool()) {
  const { userId, attemptId } = params;
  const {
    rows: [attempt],
  } = await db.query(
    `SELECT ${ATTEMPT_COLUMNS} FROM learning.learning_pronunciation_attempts WHERE id = $1 AND user_id = $2`,
    [attemptId, userId],
  );
  return attempt ?? null;
}

// Newest first (matches index learning_pronunciation_history). Undefined when `afterId` is not this user's attempt.
export async function listAttempts(params = {}, db = getPool()) {
  const { userId, taskId = null, afterId = null, limit } = params;
  if (afterId) {
    const {
      rows: [after],
    } = await db.query('SELECT 1 FROM learning.learning_pronunciation_attempts WHERE id = $1 AND user_id = $2', [
      afterId,
      userId,
    ]);
    if (!after) return undefined;
  }
  const { rows } = await db.query(
    `SELECT ${ATTEMPT_COLUMNS} FROM learning.learning_pronunciation_attempts
    WHERE user_id = $1 AND ($2::uuid IS NULL OR task_id = $2::uuid)
      AND ($3::uuid IS NULL OR (created_at, id) <
        (SELECT p.created_at, p.id FROM learning.learning_pronunciation_attempts p WHERE p.id = $3::uuid))
    ORDER BY created_at DESC, id DESC LIMIT $4`,
    [userId, taskId, afterId, limit + 1],
  );
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? items.at(-1).id : null };
}

export async function countPendingMedia(params = {}, db = getPool()) {
  const { userId } = params;
  await lockUser({ userId }, db);
  const {
    rows: [row],
  } = await db.query(
    `SELECT count(*)::integer AS count FROM learning.learning_media_objects
    WHERE owner_id = $1 AND purpose = 'pronunciation' AND status = 'pending' AND expires_at > clock_timestamp()`,
    [userId],
  );
  return row.count;
}

// Audio phát âm hết hạn sau 24 giờ; consent đã được contract bắt buộc trước khi tới đây.
export async function insertMedia(params = {}, db = getPool()) {
  const { id, userId, storageKey, contentType, sizeBytes, durationMs } = params;
  const {
    rows: [media],
  } = await db.query(
    `INSERT INTO learning.learning_media_objects
      (id, owner_id, purpose, storage_key, content_type, size_bytes, duration_ms, consented_at, expires_at)
    VALUES ($1, $2, 'pronunciation', $3, $4, $5, $6, now(), now() + interval '24 hours')
    RETURNING ${MEDIA_COLUMNS}`,
    [id, userId, storageKey, contentType, sizeBytes, durationMs],
  );
  return media;
}

export async function getMedia(params = {}, db = getPool()) {
  const { userId, mediaId, lock = false } = params;
  const {
    rows: [media],
  } = await db.query(
    `SELECT ${MEDIA_COLUMNS} FROM learning.learning_media_objects
    WHERE id = $1 AND owner_id = $2 AND purpose = 'pronunciation'${lock ? ' FOR UPDATE' : ''}`,
    [mediaId, userId],
  );
  return media ?? null;
}

// Only 'ready' and 'rejected' are set here; 'deleted' belongs to the cleanup worker (needs deleted_at).
export async function setMediaStatus(params = {}, db = getPool()) {
  const { mediaId, status } = params;
  const {
    rows: [media],
  } = await db.query(
    `UPDATE learning.learning_media_objects SET status = $2 WHERE id = $1
    RETURNING ${MEDIA_COLUMNS}`,
    [mediaId, status],
  );
  return media;
}
