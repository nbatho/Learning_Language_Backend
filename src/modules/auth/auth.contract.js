import {
  confirmation,
  dateTime,
  email,
  get,
  object,
  optional,
  post,
  receipt,
  ref,
  str,
} from '../../shared/contract.js';

const password = {
  ...str(72),
  minLength: 8,
  description: 'Tối đa 72 byte UTF-8.',
};
const idToken = object({ idToken: str(10000) });

export const schemas = {
  AuthSession: object({
    accessToken: str(4096),
    refreshToken: str(64),
    expiresAt: dateTime,
    user: ref('UserProfile'),
  }),
};

export const routes = [
  post('/register', 'register', 'Đăng ký tài khoản và gửi OTP email', {
    public: true,
    status: 201,
    body: object({ email: email(), password, displayName: str(100) }),
    data: receipt,
  }),
  post('/otp/request', 'requestOtp', 'Gửi lại mã OTP email', {
    public: true,
    body: object({ email: email() }),
    data: confirmation,
  }),
  post('/otp/verify', 'verifyOtp', 'Xác minh mã OTP', {
    public: true,
    body: object({
      email: email(),
      code: { type: 'string', pattern: '^[0-9]{6}$' },
    }),
    data: confirmation,
  }),
  post('/login', 'login', 'Đăng nhập và cấp phiên JWT', {
    public: true,
    body: object({ email: email(), password: str(128) }),
    data: ref('AuthSession'),
  }),
  post('/google', 'googleLogin', 'Đăng nhập bằng Google ID token đã xác minh', {
    public: true,
    body: idToken,
    data: ref('AuthSession'),
  }),
  post('/google/link', 'linkGoogle', 'Liên kết Google với tài khoản đang đăng nhập', {
    body: idToken,
    data: confirmation,
  }),
  get('/google/authorize', 'googleAuthorize', 'Chuyển tới Google OAuth 2.0 với PKCE', {
    public: true,
    redirect: true,
    data: confirmation,
  }),
  get('/google/callback', 'googleCallback', 'Nhận authorization code và cấp phiên JWT', {
    public: true,
    query: object({
      state: str(128),
      code: optional(str(4096)),
      error: optional(str(200)),
      error_description: optional(str(1000)),
      scope: optional(str(2000)),
      authuser: optional(str(10)),
      prompt: optional(str(100)),
      hd: optional(str(255)),
    }),
    data: ref('AuthSession'),
  }),
  post('/token/refresh', 'refreshToken', 'Làm mới access token', {
    public: true,
    body: object({ refreshToken: str(4096) }),
    data: object({
      accessToken: str(4096),
      refreshToken: str(4096),
      expiresAt: dateTime,
    }),
  }),
  post('/logout', 'logout', 'Đăng xuất', { data: confirmation }),
  post('/logout-all', 'logoutAll', 'Đăng xuất khỏi mọi thiết bị', { data: confirmation }),
  post('/password/change', 'changePassword', 'Đổi mật khẩu khi đang đăng nhập', {
    body: object({ currentPassword: str(128), newPassword: password }),
    data: confirmation,
  }),
  post('/password/reset-request', 'requestPasswordReset', 'Yêu cầu đặt lại mật khẩu', {
    public: true,
    body: object({ email: { type: 'string', format: 'email' } }),
    data: confirmation,
  }),
  post('/password/reset', 'resetPassword', 'Đặt lại mật khẩu và thu hồi các phiên', {
    public: true,
    body: object({ token: str(4096), newPassword: password }),
    data: confirmation,
  }),
];
