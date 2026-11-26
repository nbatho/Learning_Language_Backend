import {
  bool,
  confirmation,
  dateTime,
  del,
  get,
  integer,
  object,
  optional,
  page,
  pagination,
  post,
  put,
  receipt,
  ref,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

// quietStart/quietEnd "HH:mm" theo timezone; bằng nhau = tắt giờ yên lặng.
const preferences = { enabled: bool, timezone: str(100), quietStart: str(5), quietEnd: str(5) };
// Minutes before a planned task its study reminder goes out (decisions-pending §10): 0, 5, 10, 15, 30 or 60.
const reminderLeadMinutes = integer(0, 60);

export const schemas = {
  NotificationPreferences: object({ ...preferences, reminderLeadMinutes, version: integer(1) }),
  NotificationEvent: object({ id: uuid, type: str(80), scheduledAt: dateTime, status: str(40) }),
};

export const routes = [
  get('/preferences', 'getPreferences', 'Tùy chọn thông báo', { data: ref('NotificationPreferences') }),
  put('/preferences', 'updatePreferences', 'Cập nhật thông báo', {
    description:
      'Ghi đè toàn bộ tùy chọn, version tăng 1. quietStart/quietEnd dạng HH:mm (24 giờ) theo timezone IANA; bằng nhau là tắt giờ yên lặng. Nhắc rơi vào giờ yên lặng bị bỏ qua (skipped), không dời.',
    // reminderLeadMinutes left out keeps the stored value, so older apps do not reset it.
    body: object({ ...preferences, reminderLeadMinutes: optional(reminderLeadMinutes) }),
    data: ref('NotificationPreferences'),
  }),
  post('/devices', 'registerDeviceToken', 'Đăng ký thiết bị', {
    description:
      'Gửi lại khi FCM token đổi hoặc sau mỗi lần đăng nhập. Thiết bị gắn với phiên đăng nhập hiện tại: logout hoặc phiên hết hạn thì ngừng gửi. Token/installationId đang thuộc tài khoản khác bị thu hồi khỏi tài khoản đó; mỗi tài khoản giữ tối đa 5 thiết bị, thiết bị lâu không thấy nhất bị thu hồi trước. Lặp lại an toàn.',
    body: object({ installationId: uuid, platform: values('android'), pushToken: str(4096) }),
    data: receipt,
  }),
  del('/devices/:deviceId', 'revokeDeviceToken', 'Thu hồi thiết bị', {
    description: 'deviceId là id trả về khi đăng ký. Thu hồi lại thiết bị đã thu hồi vẫn trả success.',
    data: confirmation,
  }),
  get('/events', 'listEvents', 'Lịch sử nhắc học', {
    description:
      'Mới nhất trước theo scheduledAt. status: pending (chờ gửi), processing (đang gửi), completed (FCM đã nhận, không có nghĩa đã hiển thị), failed, cancelled (lịch đổi), skipped (tắt thông báo, giờ yên lặng, vượt 3 nhắc/ngày, không có thiết bị hoặc quá hạn).',
    query: pagination,
    data: page(ref('NotificationEvent')),
  }),
];
