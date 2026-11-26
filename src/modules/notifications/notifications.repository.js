import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

const EVENT_COLUMNS = `id, type, scheduled_at AS "scheduledAt", status`;

// Serializes device registrations of one user until the transaction ends.
export async function lockUser(params = {}, db = getPool()) {
  const { userId } = params;
  await db.query('SELECT 1 FROM learning.learning_users WHERE id = $1 FOR UPDATE', [userId]);
}

export async function getPreferences(params = {}, db = getPool()) {
  const { userId } = params;
  const {
    rows: [row],
  } = await db.query('SELECT notification_preferences AS preferences FROM learning.learning_users WHERE id = $1', [
    userId,
  ]);
  return row?.preferences ?? null;
}

// Ghi đè các trường của contract, giữ enabledTypes; version tăng trong cùng câu lệnh (khóa hàng).
// reminderLeadMinutes undefined giữ giá trị cũ. Đổi giá trị thì dời luôn các nhắc học chưa gửi; nhắc mà mốc mới
// đã qua được gửi ngay (vẫn trước giờ học).
export async function updatePreferences(params = {}, db = getPool()) {
  const { userId, enabled, timezone, quietStart, quietEnd, reminderLeadMinutes = null } = params;
  const {
    rows: [row],
  } = await db.query(
    `UPDATE learning.learning_users SET notification_preferences = notification_preferences || jsonb_build_object(
      'enabled', $2::boolean, 'timezone', $3::text, 'quietStart', $4::text, 'quietEnd', $5::text,
      'version', coalesce((notification_preferences->>'version')::integer, 1) + 1, 'updatedAt', now())
      || CASE WHEN $6::int IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('reminderLeadMinutes', $6::int) END
    WHERE id = $1
    RETURNING notification_preferences AS preferences`,
    [userId, enabled, timezone, quietStart, quietEnd, reminderLeadMinutes],
  );
  if (row && reminderLeadMinutes !== null) {
    await db.query(
      `UPDATE learning.learning_notification_events e
      SET scheduled_at = greatest(now(), t.scheduled_at - make_interval(mins => $2)),
        next_attempt_at = greatest(now(), t.scheduled_at - make_interval(mins => $2))
      FROM learning.learning_plan_tasks t
      WHERE e.user_id = $1 AND e.type = 'study_reminder' AND e.status = 'pending'
        AND t.id = e.task_id AND t.user_id = e.user_id AND t.status = 'scheduled' AND t.scheduled_at > now()`,
      [userId, reminderLeadMinutes],
    );
  }
  return row?.preferences ?? null;
}

// --- Thiết bị. Thu hồi: tắt dòng, bỏ push token (để đăng ký lại được) và hủy delivery chưa gửi.
// Không đổi user_id của dòng cũ: delivery lịch sử vẫn trỏ đúng chủ sở hữu.
// `condition` is a constant SQL fragment of this file, never user input.
async function revokeWhere(db, condition, values) {
  const { rows } = await db.query(
    `WITH revoked AS (
      UPDATE learning.learning_device_tokens d SET enabled = false, token = NULL, revoked_at = now()
      WHERE d.enabled AND ${condition}
      RETURNING d.id
    ), cancelled AS (
      UPDATE learning.learning_notification_deliveries x SET status = 'cancelled', claim_until = NULL
      FROM revoked WHERE x.device_id = revoked.id AND x.status = 'pending'
    )
    SELECT id FROM revoked`,
    values,
  );
  return rows.map(({ id }) => id);
}

// Token hoặc installation đang bật ở tài khoản/dòng khác: thiết bị đã đổi chủ hoặc cài lại.
export async function revokeConflictingDevices(params = {}, db = getPool()) {
  const { userId, installationId, token } = params;
  return revokeWhere(
    db,
    '(d.token = $3 OR d.installation_id = $2) AND NOT (d.user_id = $1 AND d.installation_id = $2)',
    [userId, installationId, token],
  );
}

export async function upsertDevice(params = {}, db = getPool()) {
  const { userId, installationId, token, platform, sessionId } = params;
  const {
    rows: [device],
  } = await db.query(
    `INSERT INTO learning.learning_device_tokens (user_id, installation_id, token, platform, session_id)
    VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (user_id, installation_id) DO UPDATE SET token = EXCLUDED.token, platform = EXCLUDED.platform,
      session_id = EXCLUDED.session_id, enabled = true, revoked_at = NULL, last_seen_at = now()
    RETURNING id`,
    [userId, installationId, token, platform, sessionId],
  );
  return device;
}

// Giữ `keep` thiết bị thấy gần nhất của user (luôn giữ thiết bị vừa đăng ký).
export async function trimDevices(params = {}, db = getPool()) {
  const { userId, deviceId, keep } = params;
  return revokeWhere(
    db,
    `d.user_id = $1 AND d.id <> $2 AND d.id NOT IN (
      SELECT k.id FROM learning.learning_device_tokens k WHERE k.user_id = $1 AND k.enabled AND k.id <> $2
      ORDER BY k.last_seen_at DESC, k.id DESC LIMIT $3)`,
    [userId, deviceId, keep - 1],
  );
}

export async function findDevice(params = {}, db = getPool()) {
  const { userId, deviceId } = params;
  const {
    rows: [device],
  } = await db.query(
    'SELECT id, enabled FROM learning.learning_device_tokens WHERE id = $1 AND user_id = $2 FOR UPDATE',
    [deviceId, userId],
  );
  return device ?? null;
}

export async function revokeDevice(params = {}, db = getPool()) {
  const { deviceId } = params;
  return revokeWhere(db, 'd.id = $1', [deviceId]);
}

export async function revokeSessionDevices(params = {}, db = getPool()) {
  const { userId, sessionId } = params;
  return revokeWhere(db, 'd.user_id = $1 AND d.session_id = $2', [userId, sessionId]);
}

// Every device of the user, or every device not registered by `exceptSessionId` (devices registered before
// sessions were tracked have no session and are always revoked).
export async function revokeUserDevices(params = {}, db = getPool()) {
  const { userId, exceptSessionId = null } = params;
  return revokeWhere(db, 'd.user_id = $1 AND d.session_id IS DISTINCT FROM $2::uuid', [userId, exceptSessionId]);
}

// Newest first (index learning_notification_history). Undefined when `afterId` is not this user's event.
export async function listEvents(params = {}, db = getPool()) {
  const { userId, afterId = null, limit } = params;
  if (afterId) {
    const {
      rows: [after],
    } = await db.query('SELECT 1 FROM learning.learning_notification_events WHERE id = $1 AND user_id = $2', [
      afterId,
      userId,
    ]);
    if (!after) return undefined;
  }
  const { rows } = await db.query(
    `SELECT ${EVENT_COLUMNS} FROM learning.learning_notification_events
    WHERE user_id = $1
      AND ($2::uuid IS NULL OR (scheduled_at, id) <
        (SELECT n.scheduled_at, n.id FROM learning.learning_notification_events n WHERE n.id = $2::uuid))
    ORDER BY scheduled_at DESC, id DESC LIMIT $3`,
    [userId, afterId, limit + 1],
  );
  const items = rows.slice(0, limit);
  return { items, next: rows.length > limit ? items.at(-1).id : null };
}

// --- Hàng đợi gửi (chỉ worker dùng). `lease` là claim_until dạng text, giữ đủ micro giây, để worker
// bị reclaim không ghi đè kết quả của worker khác.

// Nhắc vẫn còn đúng lịch: event cùng schedule_version với task, task còn 'scheduled', plan đang 'active'.
const SCHEDULE_CURRENT = `e.schedule_version = t.schedule_version AND t.status = 'scheduled' AND p.status = 'active'`;
const EVENT_SCHEDULE = `JOIN learning.learning_plan_tasks t ON t.id = e.task_id AND t.user_id = e.user_id
  JOIN learning.learning_study_plans p ON p.id = t.plan_id AND p.user_id = t.user_id`;
// Thiết bị còn bật và phiên đăng nhập đã đăng ký nó còn hiệu lực (logout/replay/hết hạn thì ngừng gửi).
const DEVICE_LIVE = `d.enabled AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()`;

// Quá expires_at (giờ kết thúc task) thì không nhắc nữa.
export async function expireEvents(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `WITH expired AS (
      SELECT id FROM learning.learning_notification_events
      WHERE status = 'pending' AND expires_at <= clock_timestamp()
      FOR UPDATE SKIP LOCKED
    )
    UPDATE learning.learning_notification_events e SET status = 'skipped', error_code = 'EXPIRED', claim_until = NULL
    FROM expired WHERE e.id = expired.id
    RETURNING e.id`,
  );
  return rows;
}

// SKIP LOCKED lets several workers dispatch different events. Rows stay locked until the transaction ends.
export async function pickDueEvents(params = {}, db = getPool()) {
  const { limit } = params;
  const { rows } = await db.query(
    `SELECT e.id, e.user_id AS "userId", e.type, e.scheduled_at AS "scheduledAt",
      (${SCHEDULE_CURRENT}) AS current, u.notification_preferences AS preferences
    FROM learning.learning_notification_events e
    ${EVENT_SCHEDULE}
    JOIN learning.learning_users u ON u.id = e.user_id
    WHERE e.status = 'pending' AND e.next_attempt_at <= clock_timestamp() AND e.expires_at > clock_timestamp()
    ORDER BY e.next_attempt_at, e.id
    LIMIT $1
    FOR UPDATE OF e SKIP LOCKED`,
    [limit],
  );
  return rows;
}

export async function setEventStatus(params = {}, db = getPool()) {
  const { eventId, status, errorCode = null } = params;
  await db.query(
    `UPDATE learning.learning_notification_events SET status = $2, error_code = $3, claim_until = NULL
    WHERE id = $1`,
    [eventId, status, errorCode],
  );
}

// Nhắc đã/đang gửi có scheduled_at trong ngày địa phương `localDate` (YYYY-MM-DD) tại `timezone`.
export async function countDispatchedOnDay(params = {}, db = getPool()) {
  const { userId, timezone, localDate } = params;
  const {
    rows: [row],
  } = await db.query(
    `SELECT count(*)::integer AS count FROM learning.learning_notification_events
    WHERE user_id = $1 AND status IN ('processing', 'completed')
      AND scheduled_at >= ($3::date::timestamp AT TIME ZONE $2)
      AND scheduled_at < (($3::date + 1)::timestamp AT TIME ZONE $2)`,
    [userId, timezone, localDate],
  );
  return row.count;
}

// Một delivery cho mỗi thiết bị đang nhận được push; trả số delivery đã tạo.
export async function fanOutDeliveries(params = {}, db = getPool()) {
  const { eventId, userId } = params;
  const { rowCount } = await db.query(
    `INSERT INTO learning.learning_notification_deliveries (event_id, device_id, user_id)
    SELECT $1, d.id, d.user_id FROM learning.learning_device_tokens d
    JOIN learning.learning_auth_sessions s ON s.id = d.session_id AND s.user_id = d.user_id
    WHERE d.user_id = $2 AND ${DEVICE_LIVE}
    ON CONFLICT (event_id, device_id) DO NOTHING`,
    [eventId, userId],
  );
  return rowCount;
}

// Worker died mid-send: retry the delivery, or fail it after the third retry. The push may already
// have reached FCM; the app de-duplicates by eventKey (collapse_key on Android).
export async function recoverStaleDeliveries(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `WITH stale AS (
      SELECT id FROM learning.learning_notification_deliveries
      WHERE status = 'processing' AND claim_until < clock_timestamp()
      FOR UPDATE SKIP LOCKED
    )
    UPDATE learning.learning_notification_deliveries x SET
      status = CASE WHEN x.retry_count < 3 THEN 'pending' ELSE 'failed' END,
      error_code = CASE WHEN x.retry_count < 3 THEN x.error_code ELSE 'SEND_TIMEOUT' END,
      retry_count = LEAST(x.retry_count + 1, 3),
      claim_until = NULL,
      next_attempt_at = clock_timestamp()
    FROM stale WHERE x.id = stale.id
    RETURNING x.id, x.status`,
  );
  return rows;
}

// Lưới an toàn trước khi gửi: planner chỉ hủy delivery của event 'pending', còn event đã dispatch
// có thể vừa bị dời lịch, thiết bị bị thu hồi hoặc phiên đã logout. Quá hạn → 'failed' EXPIRED.
export async function cancelInvalidDeliveries(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `WITH invalid AS (
      SELECT x.id, e.expires_at <= clock_timestamp() AS expired
      FROM learning.learning_notification_deliveries x
      JOIN learning.learning_notification_events e ON e.id = x.event_id AND e.user_id = x.user_id
      ${EVENT_SCHEDULE}
      JOIN learning.learning_device_tokens d ON d.id = x.device_id
      LEFT JOIN learning.learning_auth_sessions s ON s.id = d.session_id
      WHERE x.status = 'pending' AND NOT coalesce(
        e.status = 'processing' AND e.expires_at > clock_timestamp() AND ${SCHEDULE_CURRENT}
        AND s.id IS NOT NULL AND ${DEVICE_LIVE}, false)
      FOR UPDATE OF x SKIP LOCKED
    )
    UPDATE learning.learning_notification_deliveries x SET
      status = CASE WHEN invalid.expired THEN 'failed' ELSE 'cancelled' END,
      error_code = CASE WHEN invalid.expired THEN 'EXPIRED' ELSE x.error_code END,
      claim_until = NULL
    FROM invalid WHERE x.id = invalid.id
    RETURNING x.id, x.status`,
  );
  return rows;
}

// SKIP LOCKED lets several workers claim different deliveries; commit before calling FCM.
export async function claimDeliveries(params = {}, db = getPool()) {
  const { limit, leaseSeconds } = params;
  const { rows } = await db.query(
    `WITH picked AS (
      SELECT x.id FROM learning.learning_notification_deliveries x
      JOIN learning.learning_notification_events e ON e.id = x.event_id AND e.user_id = x.user_id
      ${EVENT_SCHEDULE}
      JOIN learning.learning_device_tokens d ON d.id = x.device_id
      JOIN learning.learning_auth_sessions s ON s.id = d.session_id
      WHERE x.status = 'pending' AND x.next_attempt_at <= clock_timestamp()
        AND e.status = 'processing' AND e.expires_at > clock_timestamp() AND ${SCHEDULE_CURRENT} AND ${DEVICE_LIVE}
      ORDER BY x.next_attempt_at, x.id
      LIMIT $1
      FOR UPDATE OF x SKIP LOCKED
    )
    UPDATE learning.learning_notification_deliveries x
    SET status = 'processing', claim_until = clock_timestamp() + $2 * interval '1 second'
    FROM picked, learning.learning_notification_events e, learning.learning_device_tokens d
    WHERE x.id = picked.id AND e.id = x.event_id AND d.id = x.device_id
    RETURNING x.id, x.claim_until::text AS lease, x.retry_count AS "retryCount", x.device_id AS "deviceId",
      d.token, e.id AS "eventId", e.event_key AS "eventKey", e.type, e.task_id AS "taskId", e.user_id AS "userId",
      e.scheduled_at AS "scheduledAt", e.expires_at AS "expiresAt"`,
    [limit, leaseSeconds],
  );
  return rows;
}

const LEASE_HELD = `status = 'processing' AND claim_until = $2::timestamptz`;

// Null when the lease was lost (the delivery was reclaimed or already finished).
// gateway_accepted: FCM đã nhận, chưa có nghĩa là đã hiển thị trên máy.
export async function acceptDelivery(params = {}, db = getPool()) {
  const { deliveryId, lease, messageId } = params;
  const {
    rows: [delivery],
  } = await db.query(
    `UPDATE learning.learning_notification_deliveries
    SET status = 'gateway_accepted', gateway_message_id = $3, gateway_accepted_at = now(),
      claim_until = NULL, error_code = NULL
    WHERE id = $1 AND ${LEASE_HELD}
    RETURNING id, status`,
    [deliveryId, lease, messageId],
  );
  return delivery ?? null;
}

export async function retryDelivery(params = {}, db = getPool()) {
  const { deliveryId, lease, delaySeconds, errorCode } = params;
  const {
    rows: [delivery],
  } = await db.query(
    `UPDATE learning.learning_notification_deliveries
    SET status = 'pending', retry_count = retry_count + 1, claim_until = NULL, error_code = $4,
      next_attempt_at = clock_timestamp() + $3 * interval '1 second'
    WHERE id = $1 AND ${LEASE_HELD} AND retry_count < 3
    RETURNING id, status`,
    [deliveryId, lease, delaySeconds, errorCode],
  );
  return delivery ?? null;
}

export async function failDelivery(params = {}, db = getPool()) {
  const { deliveryId, lease, errorCode } = params;
  const {
    rows: [delivery],
  } = await db.query(
    `UPDATE learning.learning_notification_deliveries
    SET status = 'failed', error_code = $3, claim_until = NULL
    WHERE id = $1 AND ${LEASE_HELD}
    RETURNING id, status`,
    [deliveryId, lease, errorCode],
  );
  return delivery ?? null;
}

// Event đã dispatch kết thúc khi mọi delivery xong: có ít nhất một FCM nhận → 'completed';
// tất cả bị hủy (đổi lịch, thu hồi thiết bị) → 'cancelled'; còn lại → 'failed'.
export async function finalizeEvents(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `WITH done AS (
      SELECT e.id FROM learning.learning_notification_events e
      WHERE e.status = 'processing' AND NOT EXISTS (
        SELECT 1 FROM learning.learning_notification_deliveries x
        WHERE x.event_id = e.id AND x.status IN ('pending', 'processing'))
      FOR UPDATE OF e SKIP LOCKED
    ), outcome AS (
      SELECT done.id,
        coalesce(bool_or(x.status IN ('gateway_accepted', 'device_confirmed')), false) AS accepted,
        coalesce(bool_and(x.status = 'cancelled'), false) AS cancelled
      FROM done LEFT JOIN learning.learning_notification_deliveries x ON x.event_id = done.id
      GROUP BY done.id
    )
    UPDATE learning.learning_notification_events e SET
      status = CASE WHEN o.accepted THEN 'completed' WHEN o.cancelled THEN 'cancelled' ELSE 'failed' END,
      error_code = CASE WHEN o.accepted THEN NULL WHEN o.cancelled THEN 'DELIVERY_CANCELLED' ELSE 'DELIVERY_FAILED' END,
      claim_until = NULL
    FROM outcome o WHERE e.id = o.id
    RETURNING e.id, e.status`,
  );
  return rows;
}
