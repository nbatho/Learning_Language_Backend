import {
  bool,
  confirmation,
  dateTime,
  del,
  get,
  object,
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

const preferences = { enabled: bool, timezone: str(100), quietStart: str(5), quietEnd: str(5) };

export const schemas = {
  NotificationPreferences: object(preferences),
  NotificationEvent: object({ id: uuid, type: str(80), scheduledAt: dateTime, status: str(40) }),
};

export const routes = [
  get('/preferences', 'getPreferences', 'Tùy chọn thông báo', { data: ref('NotificationPreferences') }),
  put('/preferences', 'updatePreferences', 'Cập nhật thông báo', {
    body: object(preferences),
    data: ref('NotificationPreferences'),
  }),
  post('/devices', 'registerDeviceToken', 'Đăng ký thiết bị', {
    body: object({ installationId: uuid, platform: values('android', 'ios'), pushToken: str(4096) }),
    data: receipt,
  }),
  del('/devices/:deviceId', 'revokeDeviceToken', 'Thu hồi thiết bị', { data: confirmation }),
  get('/events', 'listEvents', 'Lịch sử nhắc học', { query: pagination, data: page(ref('NotificationEvent')) }),
];
