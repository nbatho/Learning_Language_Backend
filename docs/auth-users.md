# Auth JWT, Google OAuth 2.0 và API user

Các route bên dưới đã triển khai trong backend Express. Base path: `/api/v2`.
PostgreSQL được truy cập qua backend; Android không nhận credential database, JWT secret hay Google client secret.

Module auth gồm: `auth.contract.js` (12 route, status 201 cho đăng ký), `auth.controller.js` (lớp HTTP, gồm cookie state và redirect của Google OAuth), `auth.service.js` (mọi luồng đăng ký/OTP/đăng nhập/Google/refresh/đăng xuất/đặt lại mật khẩu), `auth.helpers.js` (JWT bằng `jsonwebtoken`, bcrypt, context config/Google/mailer, `verifyAccessToken` cho middleware) và `auth.repository.js` (SQL). Module users gồm contract, controller, service (6 route + `findProfile` cho auth) và repository. Adapter Google/Resend nằm trong `integrations/auth-providers.js`. Kết nối DB theo từng app/request được truyền qua context tại lớp database, không thay cấu hình toàn cục.

## Cấu hình và chạy

1. Giữ các biến kết nối DB hiện có; thêm biến mới từ `.env.example` vào `.env`.
2. Tạo JWT secret ngẫu nhiên, tối thiểu 32 byte:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

   Đặt kết quả vào `JWT_SECRET`; giữ `JWT_ISSUER` và `JWT_AUDIENCE` giống nhau ở mọi instance backend. Đổi secret làm token/challenge hiện tại mất hiệu lực.
3. Cho đăng nhập Google trên Android, tạo OAuth client theo ứng dụng/package và SHA của bản ký. Cấu hình SDK xin ID token với **Web/server client ID**, rồi thêm audience thực tế đó vào `GOOGLE_CLIENT_IDS` (danh sách phân cách bằng dấu phẩy).
4. Cho đăng nhập qua trình duyệt, cấu hình `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` của Web OAuth client và `GOOGLE_REDIRECT_URI`. Đăng ký chính xác redirect URI này trong Google Cloud Console. Ví dụ local: `http://127.0.0.1:3000/api/v2/auth/google/callback`. Giữ cùng hostname khi mở authorize và callback để cookie hoạt động. Production dùng HTTPS.
5. Đăng ký email/password, gửi lại OTP và khôi phục mật khẩu dùng SDK `resend`. Điền `RESEND_API_KEY` từ Resend dashboard và `RESEND_FROM`, ví dụ `Learning Language <auth@your-domain.com>`, với domain đã xác minh trên Resend. Cấu hình `PASSWORD_RESET_URL` là trang frontend tiếp nhận `?token=...`; trang đó gọi API đặt lại mật khẩu. Google login không cần Resend. Request gửi email có timeout 10 giây; provider từ chối hoặc lỗi mạng trả 503 `SERVICE_UNAVAILABLE`.
6. Sau khi chọn đúng database và xem migration, áp dụng schema mới:

   ```powershell
   npm run db:migrations
   npm run db:migrate -- --apply
   npm start
   ```

Migration `008_auth_users.sql` bổ sung email/ngôn ngữ/múi giờ và 5 bảng riêng cho credential, session, refresh history, OAuth request và challenge. Migration cũ được giữ nguyên. Bộ kiểm thử chạy migration trong PGlite; việc viết code không tự áp dụng migration lên Supabase.

Mở Swagger tại `http://127.0.0.1:3000/api-docs/`. Auth/user có `x-implementation-status: implemented` trong OpenAPI. Thiếu JWT, Google hoặc Resend trả 503 với mã lỗi tương ứng.

Android có thể cấu hình `PASSWORD_RESET_URL=learninglanguage://auth/reset-password`. Chỉ đúng scheme/host/path này, không query hoặc fragment, được cho phép ngoài quy tắc HTTPS hiện có; mailer thêm token vào query khi gửi. `GOOGLE_REDIRECT_URI` vẫn yêu cầu HTTPS (hoặc HTTP localhost ở development). Không cần thay API hay database cho tích hợp Android.

## Endpoint auth

| Method | Path | Input / hành vi |
|---|---|---|
| POST | `/auth/register` | `{email,password,displayName}`; mật khẩu tối thiểu 8 ký tự, tối đa 72 byte UTF-8, tên tối đa 100. Trả 201 `{id,status:"pending_verification"}` và gửi OTP email. |
| POST | `/auth/otp/request` | `{email}`; gửi lại OTP cho tài khoản email chưa xác minh. Trả `{success:true}` cả khi không có tài khoản phù hợp. |
| POST | `/auth/otp/verify` | `{email,code}`; OTP 6 chữ số, hạn 10 phút, tối đa 5 lần sai. Thành công tiêu thụ mã và xác minh email. |
| POST | `/auth/login` | `{email,password}`; email phải đã xác minh. Trả session JWT và user. |
| POST | `/auth/google` | `{idToken}`; xác minh Google token, dùng danh tính đã liên kết hoặc liên kết với tài khoản mật khẩu đủ điều kiện. Email mới tạo user `learner`. |
| POST | `/auth/google/link` | Bearer JWT + `{idToken}`; liên kết danh tính Google đã xác minh với user hiện tại. |
| GET | `/auth/google/authorize` | Mở trực tiếp trong trình duyệt; trả 302 tới Google, đặt cookie state HttpOnly. |
| GET | `/auth/google/callback` | Google gọi với `state` và `code`; kiểm tra cookie, state một lần, nonce và PKCE, rồi trả JSON session ứng dụng. Khi từ chối đăng nhập trả 401. |
| POST | `/auth/token/refresh` | `{refreshToken}`; trả access token và refresh token mới. |
| POST | `/auth/logout` | Bearer JWT; thu hồi phiên hiện tại, cả access token lẫn refresh token. |
| POST | `/auth/logout-all` | Bearer JWT; thu hồi mọi phiên và mọi thiết bị nhận push của user, kể cả phiên hiện tại. |
| POST | `/auth/password/change` | Bearer JWT; `{currentPassword,newPassword}`. Sai mật khẩu hiện tại trả 403 (không phải 401, để app không tưởng token hết hạn); tài khoản chỉ có Google trả 409; mật khẩu mới phải khác mật khẩu cũ. Giữ phiên hiện tại, thu hồi các phiên/thiết bị khác và vô hiệu link reset còn hạn. |
| POST | `/auth/password/reset-request` | `{email}`; gửi liên kết reset nếu có tài khoản local đang hoạt động. Response thành công luôn `{success:true}`. |
| POST | `/auth/password/reset` | `{token,newPassword}`; mật khẩu tối thiểu 8 ký tự, tối đa 72 byte UTF-8; token một lần, hạn 15 phút; đổi mật khẩu và thu hồi mọi phiên của user. |

Google token được xác minh bằng `google-auth-library`: chữ ký RSA, issuer, audience, thời hạn và email đã xác minh. User Google được nhận diện bằng `sub`; việc đổi email ở Google không tạo user mới. Với địa chỉ Gmail hoặc Google Workspace (claim `hd`), lần đăng nhập đầu tự liên kết nếu email trùng với tài khoản mật khẩu đang hoạt động, đã xác minh email và chưa liên kết Google. Cả hai phương thức đăng nhập dùng cùng hồ sơ. Tài khoản mật khẩu đang chờ xác minh cần hoàn tất OTP. Với địa chỉ bên thứ ba, đăng nhập tài khoản hiện có rồi gọi `/auth/google/link` để liên kết.

Session khi đăng nhập:

```json
{
  "data": {
    "accessToken": "<JWT của ứng dụng>",
    "refreshToken": "<token ngẫu nhiên>",
    "expiresAt": "2026-10-02T08:15:00.000Z",
    "user": {
      "id": "<UUID>",
      "displayName": "Nguyễn An",
      "email": "an@example.com",
      "preferredLanguage": null,
      "timezone": "Asia/Ho_Chi_Minh",
      "uiLocale": "vi",
      "explanationLocale": "vi",
      "roles": ["learner"],
      "createdAt": "2026-10-02T08:00:00.000Z",
      "updatedAt": "2026-10-02T08:00:00.000Z"
    }
  },
  "requestId": "<UUID>"
}
```

Access token dùng HS256 qua `jsonwebtoken`, hạn 15 phút, có `sub`, `sid`, `iss`, `aud`, `iat`, `exp`. Xác minh bắt buộc đúng thuật toán, issuer, audience, các claim và thời hạn. Refresh token là chuỗi ngẫu nhiên 64 ký tự; DB chỉ giữ SHA-256. Phiên hết hạn sau 30 ngày kể từ đăng nhập; refresh không kéo dài hạn phiên. Backend kiểm tra phiên và trạng thái user ở mỗi request, đồng thời đọc vai trò hiện tại từ DB.

Frontend lưu token trong vùng lưu trữ bảo mật của nền tảng, gửi `Authorization: Bearer <accessToken>` khi gọi API riêng tư. Khi hết hạn access token, gọi refresh một lần và thay cả hai token. **Chỉ cho một request refresh đang chạy tại một thời điểm**: dùng lại refresh token đã tiêu thụ sẽ thu hồi toàn bộ phiên đó, kể cả token vừa được cấp. Khi refresh bị từ chối, xóa token phía client và đăng nhập lại.

Mật khẩu mới dùng bcrypt với salt ngẫu nhiên và cost 12. Đăng ký/reset từ chối mật khẩu vượt 72 byte UTF-8 bằng 422, vì bcrypt chỉ xử lý 72 byte đầu; mật khẩu chứa tiếng Việt có thể đạt giới hạn trước 72 ký tự. Login bằng bcrypt từ chối mật khẩu dài hơn giới hạn để tránh chấp nhận phần đầu trùng nhau. Hash scrypt cũ vẫn được kiểm tra; sau login thành công, mật khẩu không quá 72 byte được chuyển sang bcrypt trong transaction. Mật khẩu scrypt cũ dài hơn giới hạn vẫn đăng nhập được, cần đổi qua reset để chuyển sang bcrypt.

OTP/reset token được hash trước khi lưu, không trả trong API. Nếu Resend lỗi sau khi đăng ký, tài khoản vẫn ở trạng thái chưa xác minh; gọi `/auth/otp/request` để gửi lại. Không log request body, token, mã OTP hay Resend API key. JWT secret được lưu trong `.env` đã bỏ qua bằng Git; `.env.example` chỉ chứa chỗ điền cấu hình.

## Endpoint user

| Method | Path | Quyền / input |
|---|---|---|
| GET | `/users/me` | Bearer JWT; lấy user từ token. |
| PATCH | `/users/me` | `{displayName?,preferredLanguage?,timezone?,uiLocale?,explanationLocale?}`; phải có ít nhất một trường. |
| PATCH | `/users/me/preferences` | `{preferredLanguage?,timezone?,uiLocale?,explanationLocale?}`; phải có ít nhất một trường. |
| DELETE | `/users/me` | Bearer JWT; body `{password}` hoặc `{idToken}` (Google ID token mới của chính tài khoản Google đã liên kết). Retrofit cần `@HTTP(method = "DELETE", hasBody = true)`. Xác nhận sai trả 403. Hồ sơ được ẩn danh (status `deleted`, xóa email/tên), xóa mật khẩu, liên kết Google, mã OTP/reset và vai trò; thu hồi mọi phiên và thiết bị; ghi audit `user.deleted`. Dữ liệu học (lượt làm, tiến độ, bài viết) vẫn gắn với id đã ẩn danh. Email/Google có thể đăng ký lại thành tài khoản mới. File ghi âm của tài khoản đã xóa được job `npm run job:media-cleanup` xóa khỏi Storage ở lần chạy kế tiếp. |
| GET | `/users/roles?userId=<UUID>` | `content_admin`; lấy danh sách vai trò của user đích. |
| POST | `/users/roles` | `content_admin`; `{userId,role}`. |
| DELETE | `/users/roles/:role?userId=<UUID>` | `content_admin`; thu hồi vai trò. |

Ngôn ngữ học: `en` hoặc `zh`; locale giao diện/giải thích: `vi`, `en`, `zh`; timezone là tên IANA hợp lệ. API hồ sơ từ chối `userId`, `email`, `roles`, `status` trong body. Vai trò gồm `learner`, `reviewer`, `content_admin`. Gán/thu hồi vai trò có transaction và audit; thao tác lặp lại không tạo audit trùng. Admin không được thu hồi `content_admin` của chính mình.

Tài khoản đầu tiên luôn là `learner`. Người vận hành cấp `content_admin` cho user đã xác định bằng SQL quản trị, sau khi thay UUID đúng:

```sql
INSERT INTO learning.learning_user_roles (user_id, role)
VALUES ('<UUID user được chọn>', 'content_admin')
ON CONFLICT DO NOTHING;
```

Giới hạn auth mặc định là 30 request/IP/15 phút, cấu hình bằng `AUTH_RATE_LIMIT_MAX`; vẫn chịu giới hạn `/api` chung. Rate limit hiện dùng bộ nhớ của instance. Chỉ cấu hình proxy/shared store khi triển khai theo hạ tầng cụ thể.

Các session/challenge hết hạn luôn bị từ chối khi đọc. Có thể dùng lịch bảo trì database để xóa session đã hết hạn (refresh history tự cascade), challenge hết hạn và OAuth request hết hạn. Authorize cũng dọn OAuth request đã hết hạn trước khi tạo request mới.

## Kiểm thử

`npm test` kiểm thử HTTP với PostgreSQL PGlite trong bộ nhớ. Google/Resend được thay bằng dependency giả cho kiểm thử luồng; riêng xác minh Google dùng JWT ký RSA thật và public key kiểm soát, không gọi mạng. Kiểm thử bao gồm OTP, reset, JWT sai/hết hạn/thiếu claim, refresh replay/đồng thời, logout, tài khoản bị khóa, OAuth state/PKCE, profile ownership, phân quyền và audit. Resend có kiểm thử payload OTP/reset, lỗi provider và cấu hình thiếu. bcrypt có kiểm thử giới hạn byte, chống cắt mật khẩu và chuyển hash scrypt cũ. Luồng Google và Resend với credential thật cần kiểm tra trên môi trường đã cấu hình.

Tham khảo chính thức: [Google backend authentication](https://developers.google.com/identity/sign-in/web/backend-auth), [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect), [Resend SDK: sender domain và timeout](https://github.com/resend/resend-node), [bcrypt: giới hạn 72 byte](https://github.com/kelektiv/node.bcrypt.js), [jsonwebtoken](https://github.com/auth0/node-jsonwebtoken).
