import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

const MEDIA_COLUMNS = `id, purpose, status, storage_key AS "storageKey", content_type AS "contentType",
  size_bytes::integer AS "sizeBytes", duration_ms AS "durationMs", expires_at AS "expiresAt",
  expires_at <= clock_timestamp() AS expired`;

// Câu mẫu chỉ hiển thị khi thuộc import đã duyệt; quyền vào bài học do service kiểm tra.
const TASK_COLUMNS = `t.id, t.exercise_id AS "exerciseId", e.lesson_id AS "lessonId", e.skill, t.course_id AS "courseId",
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
  const { lessonId, skills, afterId = null, limit } = params;
  if (afterId) {
    const {
      rows: [after],
    } = await db.query(`SELECT 1 ${TASK_FROM} WHERE t.id = $1 AND e.lesson_id = $2 AND e.skill = ANY($3::text[])`, [
      afterId,
      lessonId,
      skills,
    ]);
    if (!after) return undefined;
  }
  const { rows } = await db.query(
    `SELECT ${TASK_COLUMNS} ${TASK_FROM}
    WHERE e.lesson_id = $1 AND e.skill = ANY($4::text[])
      AND ($2::uuid IS NULL OR (e.position, t.id) >
        (SELECT pe.position, pt.id FROM learning.learning_pronunciation_tasks pt
          JOIN learning.learning_exercises pe ON pe.id = pt.exercise_id WHERE pt.id = $2::uuid))
    ORDER BY e.position, t.id LIMIT $3`,
    [lessonId, afterId, limit + 1, skills],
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
    WHERE owner_id = $1 AND status = 'pending' AND expires_at > clock_timestamp()`,
    [userId],
  );
  return row.count;
}

// Audio phát âm hết hạn sau 24 giờ; consent đã được contract bắt buộc trước khi tới đây.
export async function insertMedia(params = {}, db = getPool()) {
  const { id, userId, storageKey, contentType, sizeBytes, durationMs, purpose = 'pronunciation' } = params;
  const {
    rows: [media],
  } = await db.query(
    `INSERT INTO learning.learning_media_objects
      (id, owner_id, purpose, storage_key, content_type, size_bytes, duration_ms, consented_at, expires_at)
    VALUES ($1, $2, $7, $3, $4, $5, $6, now(), now() + interval '24 hours')
    RETURNING ${MEDIA_COLUMNS}`,
    [id, userId, storageKey, contentType, sizeBytes, durationMs, purpose],
  );
  return media;
}

export async function getMedia(params = {}, db = getPool()) {
  // purpose null: any purpose (upload/complete). Pronunciation attempts only accept 'pronunciation' media.
  const { userId, mediaId, lock = false, purpose = 'pronunciation' } = params;
  const {
    rows: [media],
  } = await db.query(
    `SELECT ${MEDIA_COLUMNS} FROM learning.learning_media_objects
    WHERE id = $1 AND owner_id = $2 AND ($3::text IS NULL OR purpose = $3)${lock ? ' FOR UPDATE' : ''}`,
    [mediaId, userId, purpose],
  );
  return media ?? null;
}

// Only 'ready' and 'rejected' are set here; 'deleted' goes through markMediaDeleted (needs deleted_at).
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

// --- Hàng đợi chấm phát âm (chỉ worker dùng). `lease` là claim_until dạng text, giữ đủ micro giây,
// để worker bị reclaim không ghi đè kết quả của worker khác.

// Worker died mid-grading: retry the attempt, or fail it after the third retry.
export async function recoverStaleAttempts(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `WITH stale AS (
      SELECT id FROM learning.learning_pronunciation_attempts
      WHERE status = 'processing' AND claim_until < clock_timestamp()
      FOR UPDATE SKIP LOCKED
    )
    UPDATE learning.learning_pronunciation_attempts a SET
      status = CASE WHEN a.retry_count < 3 THEN 'pending' ELSE 'failed' END,
      error_code = CASE WHEN a.retry_count < 3 THEN NULL ELSE 'EVALUATION_TIMEOUT' END,
      retry_count = LEAST(a.retry_count + 1, 3),
      claim_until = NULL,
      next_attempt_at = clock_timestamp()
    FROM stale, learning.learning_media_objects m
    WHERE a.id = stale.id AND m.id = a.media_id
    RETURNING a.id, a.status, a.media_id AS "mediaId", m.storage_key AS "storageKey"`,
  );
  return rows;
}

// Audio phát âm chỉ giữ 24 giờ: lượt chưa chấm mà audio đã hết hạn/bị xóa thì không thể chấm nữa.
export async function failExpiredAttempts(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `WITH expired AS (
      SELECT a.id FROM learning.learning_pronunciation_attempts a
      JOIN learning.learning_media_objects m ON m.id = a.media_id
      WHERE a.status = 'pending' AND (m.status <> 'ready' OR m.expires_at <= clock_timestamp())
      FOR UPDATE OF a SKIP LOCKED
    )
    UPDATE learning.learning_pronunciation_attempts a
    SET status = 'failed', error_code = 'MEDIA_EXPIRED', claim_until = NULL
    FROM expired, learning.learning_media_objects m
    WHERE a.id = expired.id AND m.id = a.media_id
    RETURNING a.id, a.status, a.media_id AS "mediaId", m.storage_key AS "storageKey"`,
  );
  return rows;
}

// SKIP LOCKED lets several workers claim different attempts; commit before calling the grader.
export async function claimAttempts(params = {}, db = getPool()) {
  const { limit, leaseSeconds } = params;
  const { rows } = await db.query(
    `WITH picked AS (
      SELECT a.id FROM learning.learning_pronunciation_attempts a
      JOIN learning.learning_media_objects m ON m.id = a.media_id
      WHERE a.status = 'pending' AND a.next_attempt_at <= clock_timestamp()
        AND m.status = 'ready' AND m.expires_at > clock_timestamp()
      ORDER BY a.next_attempt_at, a.id
      LIMIT $1
      FOR UPDATE OF a SKIP LOCKED
    )
    UPDATE learning.learning_pronunciation_attempts a
    SET status = 'processing', claim_until = clock_timestamp() + $2 * interval '1 second'
    FROM picked, learning.learning_pronunciation_tasks t, learning.learning_media_objects m
    WHERE a.id = picked.id AND t.id = a.task_id AND m.id = a.media_id
    RETURNING a.id, a.claim_until::text AS lease, a.retry_count AS "retryCount", a.media_id AS "mediaId",
      t.reference_text AS "referenceText", t.language_code AS "languageCode", t.rubric_version AS "rubricVersion",
      m.storage_key AS "storageKey", m.expires_at AS "mediaExpiresAt"`,
    [limit, leaseSeconds],
  );
  return rows;
}

const LEASE_HELD = `status = 'processing' AND claim_until = $2::timestamptz`;

// Null when the lease was lost (the attempt was reclaimed or already finished).
export async function completeAttempt(params = {}, db = getPool()) {
  const { attemptId, lease, transcript, metrics, wordFeedback, evaluatorVersion } = params;
  const {
    rows: [attempt],
  } = await db.query(
    `UPDATE learning.learning_pronunciation_attempts
    SET status = 'completed', transcript = $3, metrics = $4::jsonb, word_feedback = $5::jsonb,
      evaluator_version = $6, completed_at = now(), claim_until = NULL, error_code = NULL
    WHERE id = $1 AND ${LEASE_HELD}
    RETURNING id, status, media_id AS "mediaId"`,
    [attemptId, lease, transcript, JSON.stringify(metrics), JSON.stringify(wordFeedback), evaluatorVersion],
  );
  return attempt ?? null;
}

export async function retryAttempt(params = {}, db = getPool()) {
  const { attemptId, lease, delaySeconds } = params;
  const {
    rows: [attempt],
  } = await db.query(
    `UPDATE learning.learning_pronunciation_attempts
    SET status = 'pending', retry_count = retry_count + 1, claim_until = NULL, error_code = NULL,
      next_attempt_at = clock_timestamp() + $3 * interval '1 second'
    WHERE id = $1 AND ${LEASE_HELD} AND retry_count < 3
    RETURNING id, status, media_id AS "mediaId"`,
    [attemptId, lease, delaySeconds],
  );
  return attempt ?? null;
}

export async function failAttempt(params = {}, db = getPool()) {
  const { attemptId, lease, errorCode } = params;
  const {
    rows: [attempt],
  } = await db.query(
    `UPDATE learning.learning_pronunciation_attempts
    SET status = 'failed', error_code = $3, claim_until = NULL
    WHERE id = $1 AND ${LEASE_HELD}
    RETURNING id, status, media_id AS "mediaId"`,
    [attemptId, lease, errorCode],
  );
  return attempt ?? null;
}

// Media whose file can go (job:media-cleanup), both purposes: every live file of a deleted account, and expired
// files nothing still needs. Still needed: an assessment answer not purged yet (reviewers listen to it) or a
// pronunciation attempt the worker has not finished (the worker releases those itself).
// Expired media can no longer be completed or attached, so nothing races with the deletion.
export async function listCleanupMedia(params = {}, db = getPool()) {
  const { limit } = params;
  const { rows } = await db.query(
    `SELECT m.id, m.storage_key AS "storageKey"
    FROM learning.learning_media_objects m JOIN learning.learning_users u ON u.id = m.owner_id
    WHERE m.status <> 'deleted' AND (
      u.status = 'deleted' OR (
        m.expires_at <= clock_timestamp()
        AND NOT EXISTS (SELECT 1 FROM learning.learning_assessment_responses r
          WHERE r.media_id = m.id AND r.purged_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM learning.learning_pronunciation_attempts a
          WHERE a.media_id = m.id AND a.status IN ('pending', 'processing'))))
    ORDER BY m.expires_at, m.id LIMIT $1`,
    [limit],
  );
  return rows;
}

// Gọi sau khi đã xóa object trên Storage; row media giữ lại cho khóa ngoại của lượt phát âm.
export async function markMediaDeleted(params = {}, db = getPool()) {
  const { mediaId } = params;
  await db.query(
    `UPDATE learning.learning_media_objects SET status = 'deleted', deleted_at = now()
    WHERE id = $1 AND status <> 'deleted'`,
    [mediaId],
  );
}
