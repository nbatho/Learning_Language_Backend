import {
  array,
  confirmation,
  dateTime,
  del,
  get,
  language,
  locale,
  nullable,
  object,
  optional,
  patch,
  post,
  ref,
  role,
  str,
  uuid,
} from '../../shared/contract.js';

const preferences = {
  preferredLanguage: optional(language),
  timezone: optional(str(100)),
  uiLocale: optional(locale),
  explanationLocale: optional(locale),
};

export const schemas = {
  UserProfile: object({
    id: uuid,
    displayName: str(100),
    email: nullable(str(320)),
    preferredLanguage: nullable(language),
    timezone: str(100),
    uiLocale: str(10),
    explanationLocale: str(10),
    roles: array(str(40)),
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
};

export const routes = [
  get('/me', 'getProfile', 'Hồ sơ người dùng', { data: ref('UserProfile') }),
  patch('/me', 'updateProfile', 'Cập nhật hồ sơ', {
    body: object({ displayName: optional(str(100)), ...preferences }),
    data: ref('UserProfile'),
  }),
  patch('/me/preferences', 'updatePreferences', 'Cập nhật tùy chọn học', {
    body: object(preferences),
    data: ref('UserProfile'),
  }),
  del('/me', 'deleteAccount', 'Xóa tài khoản', {
    body: object({ password: optional(str(128)), idToken: optional(str(10000)) }),
    data: confirmation,
  }),
  get('/roles', 'listRoles', 'Danh sách vai trò', {
    roles: ['content_admin'],
    query: object({ userId: uuid }),
    data: array(str(40)),
  }),
  post('/roles', 'assignRole', 'Gán vai trò', {
    roles: ['content_admin'],
    body: object({ userId: uuid, role }),
    data: confirmation,
  }),
  del('/roles/:role', 'revokeRole', 'Thu hồi vai trò', {
    roles: ['content_admin'],
    query: object({ userId: uuid }),
    data: confirmation,
  }),
];
