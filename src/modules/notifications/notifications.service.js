import { withTransaction } from '../../database/transaction.js';
import { conflict, notFound, unauthorized, validationError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger.js';
import * as repository from './notifications.repository.js';

// docs/decisions-pending.md §10 (chốt 26/11/2026): người học chọn nhắc trước giờ học bao lâu; mặc định như planner.
export const REMINDER_LEADS = [0, 5, 10, 15, 30, 60];
const DEFAULT_REMINDER_LEAD = 15;

// Tùy chọn, token thiết bị, lịch sử nhắc học và hàng đợi gửi push (worker src/jobs/notification-worker.js).
// Outbox nhắc học do planner tạo trong transaction đổi lịch (planner.repository.js queueReminders);
// worker kiểm tra lại lịch, tùy chọn, giờ yên lặng và giới hạn ngày ngay lúc gửi.

const DEFAULT_TIMEZONE = 'Asia/Ho_Chi_Minh';
const REMINDER_TYPES = ['study_reminder', 'due_reminder', 'overdue_reminder'];
// Tối đa 3 nhắc/ngày địa phương/người (docs/database-design.md); nhắc vượt giới hạn bị bỏ qua.
const MAX_EVENTS_PER_DAY = 3;
// Mỗi tài khoản giữ tối đa 5 thiết bị nhận push; thiết bị lâu không thấy nhất bị thu hồi trước.
const MAX_DEVICES = 5;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
// IANA names only: PostgreSQL reads offsets such as '+07:00' as POSIX zones with the sign inverted.
const ZONE_NAME = /^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const requireUser = (user) => {
  if (!user?.id) throw unauthorized('Authentication is required.');
};

function validTimezone(timezone) {
  if (typeof timezone !== 'string' || !ZONE_NAME.test(timezone)) return false;
  try {
    return Boolean(new Intl.DateTimeFormat('en-US', { timeZone: timezone }).resolvedOptions().timeZone);
  } catch {
    return false;
  }
}

// jsonb lưu giờ dạng "HH:mm:ss" (mặc định của migration 006); API dùng "HH:mm".
function readPreferences(stored = {}) {
  const time = (value, fallback) =>
    typeof value === 'string' && TIME.test(value.slice(0, 5)) ? value.slice(0, 5) : fallback;
  return {
    enabled: stored.enabled !== false,
    enabledTypes: Array.isArray(stored.enabledTypes) ? stored.enabledTypes : REMINDER_TYPES,
    timezone: validTimezone(stored.timezone) ? stored.timezone : DEFAULT_TIMEZONE,
    quietStart: time(stored.quietStart, '22:00'),
    quietEnd: time(stored.quietEnd, '07:00'),
    reminderLeadMinutes: REMINDER_LEADS.includes(stored.reminderLeadMinutes)
      ? stored.reminderLeadMinutes
      : DEFAULT_REMINDER_LEAD,
    version: Number.isInteger(stored.version) && stored.version > 0 ? stored.version : 1,
  };
}

function toPreferences(stored) {
  const { enabled, timezone, quietStart, quietEnd, reminderLeadMinutes, version } = readPreferences(stored ?? {});
  return { enabled, timezone, quietStart, quietEnd, reminderLeadMinutes, version };
}

const invalidCursor = () => validationError('Invalid cursor.', [{ field: 'query.cursor', message: 'Invalid cursor' }]);

// Opaque cursor: base64url JSON { i: <last item id> }.
function decodeCursor(cursor) {
  try {
    const { i } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof i === 'string' && UUID.test(i)) return i.toLowerCase();
  } catch {
    /* rejected below */
  }
  throw invalidCursor();
}

const encodeCursor = (id) => Buffer.from(JSON.stringify({ i: id })).toString('base64url');

function toEvent({ id, type, scheduledAt, status }) {
  return { id, type, scheduledAt: new Date(scheduledAt).toISOString(), status };
}

// Lấy tùy chọn thông báo và giờ yên lặng.
export async function getPreferences({ user } = {}) {
  requireUser(user);
  const stored = await repository.getPreferences({ userId: user.id });
  if (!stored) throw notFound('User was not found.');
  return toPreferences(stored);
}

// Cập nhật tùy chọn thông báo. Tắt thông báo không hủy nhắc đã tạo: worker kiểm tra lại lúc gửi,
// nên bật lại kịp thì nhắc vẫn đi. Planner chỉ không tạo nhắc mới khi đang tắt.
export async function updatePreferences({ user, input } = {}) {
  requireUser(user);
  const { enabled, timezone, quietStart, quietEnd, reminderLeadMinutes } = input.body;
  const details = [];
  if (reminderLeadMinutes !== undefined && !REMINDER_LEADS.includes(reminderLeadMinutes)) {
    details.push({ field: 'body.reminderLeadMinutes', message: `Expected one of ${REMINDER_LEADS.join(', ')}` });
  }
  if (!validTimezone(timezone)) details.push({ field: 'body.timezone', message: 'Expected an IANA timezone' });
  if (!TIME.test(quietStart)) details.push({ field: 'body.quietStart', message: 'Expected HH:mm' });
  if (!TIME.test(quietEnd)) details.push({ field: 'body.quietEnd', message: 'Expected HH:mm' });
  if (details.length) throw validationError('Invalid request data.', details);
  const stored = await repository.updatePreferences({
    userId: user.id,
    enabled,
    timezone,
    quietStart: `${quietStart}:00`,
    quietEnd: `${quietEnd}:00`,
    reminderLeadMinutes,
  });
  if (!stored) throw notFound('User was not found.');
  return toPreferences(stored);
}

// Đăng ký token thiết bị cho người dùng đã xác thực, gắn với phiên đăng nhập hiện tại.
// Token/installation đang bật ở tài khoản khác được thu hồi trước khi bật cho tài khoản này.
export async function registerDeviceToken({ user, input, pool } = {}) {
  requireUser(user);
  if (!user.sessionId) throw unauthorized('A session access token is required.');
  const installationId = input.body.installationId.toLowerCase();
  const { platform, pushToken: token } = input.body;
  try {
    const device = await withTransaction(async (client) => {
      await repository.lockUser({ userId: user.id }, client);
      await repository.revokeConflictingDevices({ userId: user.id, installationId, token }, client);
      const registered = await repository.upsertDevice(
        { userId: user.id, installationId, token, platform, sessionId: user.sessionId },
        client,
      );
      await repository.trimDevices({ userId: user.id, deviceId: registered.id, keep: MAX_DEVICES }, client);
      return registered;
    }, pool);
    return { id: device.id, status: 'active' };
  } catch (error) {
    // Another account registered the same token or installation at the same moment.
    if (error?.code === '23505') throw conflict('This device was registered concurrently. Try again.');
    throw error;
  }
}

// Thu hồi token thiết bị; thu hồi lại vẫn thành công.
export async function revokeDeviceToken({ user, input, pool } = {}) {
  requireUser(user);
  await withTransaction(async (client) => {
    const device = await repository.findDevice({ userId: user.id, deviceId: input.params.deviceId }, client);
    if (!device) throw notFound('Device was not found.');
    if (device.enabled) await repository.revokeDevice({ deviceId: device.id }, client);
  }, pool);
  return { success: true };
}

// Logout: thu hồi thiết bị đã đăng ký bằng phiên này (gọi trong transaction của auth).
export async function revokeSessionDevices({ userId, sessionId, db } = {}) {
  return repository.revokeSessionDevices({ userId, sessionId }, db);
}

// Đổi mật khẩu/đăng xuất mọi nơi/xóa tài khoản: thu hồi mọi thiết bị của user, trừ thiết bị của phiên được giữ.
export async function revokeUserDevices({ userId, exceptSessionId = null, db } = {}) {
  return repository.revokeUserDevices({ userId, exceptSessionId }, db);
}

// Liệt kê lịch sử sự kiện nhắc học, mới nhất trước.
export async function listEvents({ user, input } = {}) {
  requireUser(user);
  const { cursor, limit = 20 } = input.query;
  const afterId = cursor ? decodeCursor(cursor) : null;
  const page = await repository.listEvents({ userId: user.id, afterId, limit });
  if (!page) throw invalidCursor();
  return { items: page.items.map(toEvent), nextCursor: page.next ? encodeCursor(page.next) : null };
}

// --- Hàng đợi gửi (chỉ worker src/jobs/notification-worker.js gọi, không phải route).

// Retry tối đa 3 lần sau lượt đầu (cột retry_count 0–3), giãn dần; không retry quá expires_at.
const RETRY_DELAYS_SECONDS = [60, 300, 900];

function localClock(timezone, at) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

// Khung [quietStart, quietEnd) theo giờ địa phương, có thể qua nửa đêm; hai mốc bằng nhau = tắt.
function inQuietHours({ quietStart, quietEnd, timezone }, at) {
  const start = toMinutes(quietStart);
  const end = toMinutes(quietEnd);
  if (start === end) return false;
  const { minutes } = localClock(timezone, at);
  return start < end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

// Nhận event đến hạn và quyết định từng event trong một transaction: lịch đã đổi → 'cancelled';
// tắt thông báo/loại nhắc → 'skipped' DISABLED; đang giờ yên lặng (lúc gửi) → QUIET_HOURS; đã có 3 nhắc
// trong ngày địa phương của scheduledAt → DAILY_LIMIT; không thiết bị nhận được → NO_DEVICE;
// còn lại tạo delivery cho từng thiết bị và chuyển 'processing'. limit 0: chỉ đánh dấu event quá hạn.
export async function dispatchEvents({ limit, now = () => new Date(), pool } = {}) {
  return withTransaction(async (client) => {
    const stats = {
      expired: (await repository.expireEvents({}, client)).length,
      dispatched: 0,
      skipped: 0,
      cancelled: 0,
    };
    const events = limit > 0 ? await repository.pickDueEvents({ limit }, client) : [];
    const finish = async (event, status, errorCode) => {
      await repository.setEventStatus({ eventId: event.id, status, errorCode }, client);
      stats[status] += 1;
    };
    for (const event of events) {
      if (!event.current) {
        await finish(event, 'cancelled', 'STALE_SCHEDULE');
        continue;
      }
      const preferences = readPreferences(event.preferences ?? {});
      if (!preferences.enabled || !preferences.enabledTypes.includes(event.type)) {
        await finish(event, 'skipped', 'DISABLED');
        continue;
      }
      if (inQuietHours(preferences, now())) {
        await finish(event, 'skipped', 'QUIET_HOURS');
        continue;
      }
      const localDate = localClock(preferences.timezone, new Date(event.scheduledAt)).date;
      const sent = await repository.countDispatchedOnDay(
        { userId: event.userId, timezone: preferences.timezone, localDate },
        client,
      );
      if (sent >= MAX_EVENTS_PER_DAY) {
        await finish(event, 'skipped', 'DAILY_LIMIT');
        continue;
      }
      const deliveries = await repository.fanOutDeliveries({ eventId: event.id, userId: event.userId }, client);
      if (deliveries === 0) {
        await finish(event, 'skipped', 'NO_DEVICE');
        continue;
      }
      await repository.setEventStatus({ eventId: event.id, status: 'processing' }, client);
      stats.dispatched += 1;
    }
    return stats;
  }, pool);
}

// Dọn delivery treo/không còn hợp lệ, rồi nhận tối đa `limit` delivery để gửi (limit 0: chỉ dọn).
// Commit trước khi worker gọi FCM.
export async function claimDeliveries({ limit, leaseSeconds, pool } = {}) {
  return withTransaction(async (client) => {
    const recovered = await repository.recoverStaleDeliveries({}, client);
    const invalid = await repository.cancelInvalidDeliveries({}, client);
    const claimed = limit > 0 ? await repository.claimDeliveries({ limit, leaseSeconds }, client) : [];
    return {
      claimed,
      retried: recovered.filter(({ status }) => status === 'pending').length,
      dropped: recovered.filter(({ status }) => status === 'failed').length + invalid.length,
    };
  }, pool);
}

// Ghi nhận kết quả từ FCM: nhận → 'gateway_accepted' (chưa phải đã hiển thị); token không còn hợp lệ →
// 'failed' và thu hồi thiết bị; lỗi tạm thời → retry nếu còn lượt và còn trước expires_at; còn lại 'failed'.
// Trả null khi worker đã mất lease.
export async function recordDeliveryResult({ input, pool } = {}) {
  const { deliveryId, deviceId, lease, retryCount, expiresAt, messageId, errorCode, retryable, unregistered } = input;
  let delivery;
  if (messageId) {
    delivery = await repository.acceptDelivery({ deliveryId, lease, messageId }, pool);
  } else if (unregistered) {
    delivery = await withTransaction(async (client) => {
      const failed = await repository.failDelivery({ deliveryId, lease, errorCode }, client);
      if (failed) await repository.revokeDevice({ deviceId }, client);
      return failed;
    }, pool);
  } else {
    const delaySeconds = RETRY_DELAYS_SECONDS[retryCount];
    const canRetry =
      retryable && delaySeconds !== undefined && Date.now() + delaySeconds * 1000 < new Date(expiresAt).getTime();
    delivery = canRetry
      ? await repository.retryDelivery({ deliveryId, lease, delaySeconds, errorCode }, pool)
      : await repository.failDelivery({ deliveryId, lease, errorCode }, pool);
  }
  if (!delivery) logger.error('notification_lease_lost', { deliveryId });
  return delivery;
}

// Đóng event đã dispatch khi mọi delivery đã xong.
export async function finalizeEvents({ pool } = {}) {
  return withTransaction((client) => repository.finalizeEvents({}, client), pool);
}
