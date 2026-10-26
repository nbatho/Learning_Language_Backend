import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

const MEDIA_COLUMNS = `id, status, storage_key AS "storageKey", content_type AS "contentType",
  size_bytes::integer AS "sizeBytes", duration_ms AS "durationMs", expires_at AS "expiresAt",
  expires_at <= clock_timestamp() AS expired`;

// Locks the owner first so concurrent uploads of one user are counted one at a time.
export async function countPendingMedia(params = {}, db = getPool()) {
  const { userId } = params;
  await db.query('SELECT 1 FROM learning.learning_users WHERE id = $1 FOR UPDATE', [userId]);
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
