# Learning_Language_Backend

Khung backend Node.js (>=22), Express 5, JavaScript ES Modules và PostgreSQL trên Supabase qua pg.
Backend dùng chung cho tiếng Trung/HSK và tiếng Anh/IELTS, chia theo module nghiệp vụ.

## Chạy local

```powershell
cd D:\Project\Learning_Language_Backend
npm install
Copy-Item .env.example .env
npm start
```

Chỉ copy .env khi chưa có file. Server mặc định tại http://127.0.0.1:3000.

- GET /health: 200 khi process đang chạy; không cần database.
- GET /health/ready: kiểm tra SELECT 1; trả 503 nếu chưa cấu hình/kết nối được DB.
- GET /api-docs/: giao diện Swagger UI cho FE; GET /openapi.yaml: hợp đồng OpenAPI gốc.
- /api/v2: đã mount 106 route nghiệp vụ của 17 module, tất cả đã triển khai (không còn route trả 501). Route không tồn tại trả 404.
- Đã có middleware bảo mật, CORS, rate limit, request ID, validation, xử lý lỗi và shutdown. `CORS_ORIGINS=*` cho phép mọi browser origin; có thể giới hạn bằng danh sách origin phân cách bởi dấu phẩy. Khởi động lại backend sau khi sửa `.env`.
- Auth dùng JWT của ứng dụng, Google OAuth 2.0 (ID token và authorization code + PKCE), đăng ký email/OTP, login, refresh rotation, logout và reset mật khẩu qua Resend. API user có hồ sơ, tùy chọn và quản lý vai trò/audit. Xem [cấu hình và ví dụ auth/user](docs/auth-users.md).

## Kết nối Supabase PostgreSQL

1. Lấy PostgreSQL connection string từ mục Connect của Supabase. Dùng direct connection khi môi trường hỗ trợ, hoặc session pooler khi cần IPv4 cho server chạy lâu dài.
2. Chọn **một** cách cấu hình trong `.env`: `DATABASE_URL` lấy nguyên connection string từ Supabase Connect (URL-encode mật khẩu), **hoặc** điền đủ `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` (mật khẩu giữ nguyên ký tự, không URL-encode). Không đưa credential vào Git hoặc Android.
3. Giữ DB_SSL=true. Nếu cần CA riêng, tải database CA từ Supabase và đặt đường dẫn vào DB_SSL_CA_PATH. Không tắt kiểm tra certificate để chữa lỗi kết nối.
4. Chạy npm run db:check. Script chỉ SELECT 1, không tạo/sửa bảng.

TLS được quản lý tập trung bởi DB_SSL/DB_SSL_CA_PATH; pool bỏ các tham số SSL trong URL để tránh ghi đè cấu hình xác minh. Để trống cả hai nhóm trường thì server có thể chạy liveness, nhưng readiness/migration báo chưa có database; điền thiếu một trong năm DB_* bị từ chối lúc khởi động.
DB_SSL=false chỉ dành cho PostgreSQL local không có TLS. Dùng tài khoản DB với quyền tối thiểu khi triển khai.
Supabase Data API/RLS cần cấu hình riêng nếu cho client truy cập trực tiếp; kết nối SQL không tự mang danh tính người dùng Android.
Đã xác nhận đủ 11 migration trên Supabase ngày 12/10/2026: 54 bảng nghiệp vụ, 1 view tiến độ và bảng lịch sử migration trong schema `learning`. Đã nạp và đối chiếu đủ 214 bộ thủ, 1.216 nét trong `learning_radical_guides`; API handwriting đọc trực tiếp bảng này.
Để dùng cấu hình DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD, xem [hướng dẫn migrate lên Supabase](docs/supabase-migration.md).
Xem [thiết kế database và ERD](docs/database-design.md), [từ điển dữ liệu](docs/database-dictionary.md)
và [các file migration](migrations/). Schema riêng `learning` chỉ truy cập qua Express;
repository dùng tên đầy đủ như `learning.learning_courses`. Migration 001–011 tạo 54 bảng nghiệp vụ và 1 view; 012–016 bổ sung audio WAV phát âm, khóa tìm pinyin, index planner, hàng đợi gửi thông báo và index cho các job định kỳ. Migration 010 bổ sung nguồn import của nghĩa từ; 011 tạo bảng hướng dẫn vẽ bộ thủ. Xem [handwriting](docs/handwriting.md) để import và dùng các bước vẽ.

Migration 007 thêm phiên luyện/đáp án từng câu, chặn hoàn thành sớm và tắt cấu hình cộng đồng cho en/zh. Xem [thiết kế luyện tập mobile](docs/mobile-practice.md).

## Cấu trúc

```text
src/
  app.js                    # Cấu hình Express, không mở port khi import
  server.js                 # Listen và graceful shutdown
  config/env.js             # Đọc và kiểm tra biến môi trường
  database/                 # Pool PostgreSQL và transaction helper
  middlewares/              # Auth, quyền, validation, request ID, lỗi
  modules/<feature>/        # contract (route + schema), controller, service, repository
  modules/health/           # Health check, mount riêng ngoài /api/v2
  routes/                   # Gộp contract, tự sinh router và mount tại /api/v2
  integrations/             # Adapter dịch vụ ngoài: Google/Resend, Supabase Storage, Gemini, FCM
  jobs/                     # Worker phát âm, worker thông báo, job hết hạn trò chơi
  shared/                   # AppError, response, logger, builder contract, idempotency
docs/                       # Phạm vi module, hướng dẫn FE và OpenAPI hợp đồng dự kiến
migrations/                 # 19 migration PostgreSQL, có checksum và transaction
seeds/                      # Ngôn ngữ và feature; không có tài khoản/học liệu giả
scripts/                    # Kiểm tra cú pháp và kết nối DB
tests/                      # Kiểm tra nền tảng HTTP và transaction
```

Các module: auth, users, courses, features, lessons, exercises, vocabulary, reviews, grammar,
handwriting (hướng dẫn vẽ 214 bộ thủ zh từ database), practice, pronunciation, assessments, games,
planner, notifications, progress.
Xem [Swagger UI](http://127.0.0.1:3000/api-docs/), [phạm vi module](docs/modules.md), [hướng dẫn tích hợp FE](docs/api-guide.md) và [OpenAPI](docs/openapi.yaml). Chạy `npm start` trước khi mở Swagger UI.

## Thêm một endpoint

1. Thêm route vào `src/modules/<name>/<name>.contract.js` (method, path, tên hàm, quyền, `query`/`body`, `data`), rồi chạy `npm run api:docs`.
2. Viết hàm controller cùng tên: `(req, res)` gọi service với `{ user: req.user, input: req.validated }` rồi `sendData(res, result)`.
3. Viết hàm service cùng tên: nhận `{ user, input }`, kiểm tra quyền, gọi repository/transaction và trả dữ liệu.
4. Viết SQL có tham số trong một hàm export của repository: `fn(params, db = getPool())`. Khi service mở transaction, truyền `client` làm tham số cuối.
5. Router tự gắn authenticate, authorize(...), validate(schema) theo contract rồi gọi controller; không viết route tay.
6. Thêm kiểm thử hành vi thực tế. Quy ước đầy đủ xem [phạm vi module](docs/modules.md#cấu-trúc-module).

Adapter auth phải xác minh token thực sự (chữ ký, hạn, issuer, audience), trả { id, roles } từ nguồn tin cậy;
token không hợp lệ trả null hoặc ném AppError(401, ...). Lỗi nhà cung cấp cần ánh xạ thành AppError(503, ...).
Không mount route riêng tư trước khi có adapter. Middleware thiếu adapter luôn từ chối truy cập.

Các thao tác nộp bài/SRS cần transaction và unique key chống ghi trùng. Mọi query trong transaction phải dùng cùng client.
Chưa có hệ thống đánh giá chữ viết/phát âm: không tự tạo điểm giả cho phần chưa triển khai.

## Kiểm tra

```powershell
npm run check
npm run lint
npm run format:check
npm test
npm run db:check
```

CI (`.github/workflows/ci.yml`) chạy check, lint, format:check và test cho mỗi push/PR vào dev và main; không cần secret.

Kiểm thử schema riêng: `npm run test:db` chạy PostgreSQL trong bộ nhớ bằng PGlite, không đọc DATABASE_URL.
`npm run db:migrations` liệt kê migration; `npm run db:docs` sinh lại từ điển dữ liệu.
Để áp dụng vào database đã cấu hình, chạy thủ công `npm run db:migrate -- --apply`,
sau đó `npm run db:seed -- --apply`. Không chạy các lệnh apply trên DB thật khi chưa chọn đúng môi trường.

HTTP/transaction tests dùng dependency giả có kiểm soát; database tests chạy SQL trên PGlite trong bộ nhớ.
Không test nào kết nối Supabase thật. db:check cần DATABASE_URL hoặc đủ năm DB_* và môi trường mạng phù hợp.

### Nạp hai bài học thử trên staging

Hai gói trong `data/curriculum/pilot` gồm EN-W01 (sắp xếp câu) và ZH03 (giới thiệu bản thân). Mỗi gói có một bài chi tiết, một điểm ngữ pháp, năm câu luyện và một đề định kỳ 10 câu về ngữ pháp, từ vựng và đọc hiểu.

Chạy `node scripts/import-curriculum-pilot.js --validate` để kiểm tra hai tệp học liệu. Trên staging đã chạy migration và nạp dữ liệu tham chiếu, đặt các biến sau trong `.env.staging-pilot` hoặc tệp môi trường riêng tương đương.

- `PILOT_DATABASE_URL` và `PILOT_DATABASE_NAME` trỏ đúng database staging. TLS mặc định bật. Dùng `PILOT_DB_SSL_CA_PATH` khi database dùng CA riêng.
- `PILOT_AUTHOR_ID` là UUID của tài khoản `content_admin` đang hoạt động.
- Sau khi duyệt học liệu, thêm `PILOT_REVIEWER_ID` của một `content_admin` khác để phát hành. Có thể thêm `PILOT_LEARNER_ID` để ghi danh và giao cả hai đề cho tài khoản thử nghiệm đó.

```powershell
node --env-file=.env.staging-pilot scripts/import-curriculum-pilot.js --dry-run
node --env-file=.env.staging-pilot scripts/import-curriculum-pilot.js --apply
```

`--dry-run` thử toàn bộ thao tác trong transaction rồi rollback. `--apply` giữ bản nháp khi chỉ có tài khoản biên soạn. Khi có người duyệt, script phát hành khóa, bài và đề. Một tài khoản thử nghiệm được giao đề có bảy ngày để bắt đầu. Nhập lại cùng gói giữ các ID và lượt làm hiện có.

Kiểm thử API cục bộ bằng `node --test tests/curriculum-pilot.test.js`. Trên Android, chạy `CurriculumPilotApiTest` với các tham số instrumentation `pilotApiUrl`, `pilotEmail` và `pilotPassword`. Dùng tài khoản thử nghiệm đã được giao cả hai đề và chưa làm hai đề này.

### Học liệu nền tảng và đề kiểm tra có nghe

Gói `data/curriculum/foundation` gồm hai mô-đun tiếng Anh và ba mô-đun tiếng Trung. Mỗi ngôn ngữ có chín điểm ngữ pháp chia ba mức. Mỗi mô-đun có một bài ngữ pháp bổ trợ và một đề cuối mô-đun. Hai mô-đun đầu của mỗi nhánh có thêm một đề định kỳ.

- Đề định kỳ dài 20 phút, gồm 3 câu nghe, 3 câu đọc, 2 câu ngữ pháp và 2 câu từ vựng. Đề cuối mô-đun dài 40 phút, gồm 5 câu nghe, 5 câu đọc, 1 bài viết và 1 bài nói. Phần viết và nói dùng rubric nội bộ với bốn tiêu chí, mỗi tiêu chí từ 0 đến 5.
- Backend trả URL WAV mới cho giọng Anh-Mỹ Piper LibriTTS-R và giọng Quan thoại Kokoro v1.1. URL cũ chuyển hướng tới bản thu mới để tiếp tục phục vụ bài học và đề đã phát hành. Mỗi tệp mới được đặt tên theo SHA-256 và hỗ trợ tải từng đoạn. [Mô hình Piper LibriTTS-R](https://huggingface.co/rhasspy/piper-voices/blob/main/en/en_US/libritts_r/medium/MODEL_CARD) · [Mô hình Kokoro v1.1](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh)
- Bộ dựng eSpeak NG và `audio-index.json` lưu bộ audio gốc dùng trong các gói nhập học liệu nền tảng.
- Các tệp `*-source.json` lưu phần bài tập, từ vựng và bài nghe/đọc của hai bộ nháp trong repo Android. Khi nguồn đổi, chạy `node scripts/build-foundation-source.js`, sau đó chạy `python scripts/build-foundation-audio.py` với eSpeak NG rồi kiểm tra lại gói. Với bản portable, truyền `--engine` và `--data-parent` để trỏ tới executable và thư mục chứa `espeak-ng-data`.

Kiểm tra học liệu và chạy đủ năm đợt qua API local với PostgreSQL trong bộ nhớ.

```powershell
node scripts/import-curriculum-foundation.js --validate
node --test tests/curriculum-foundation.test.js
```

Để nhập staging, triển khai backend đã chứa WAV, áp dụng migration đến `019` và nạp dữ liệu tham chiếu. Đặt `FOUNDATION_DATABASE_URL`, `FOUNDATION_DATABASE_NAME` và `FOUNDATION_AUTHOR_ID` trong `.env.staging-foundation`. TLS mặc định bật. Hai người biên soạn và duyệt dùng tài khoản `content_admin` khác nhau.

```powershell
node --env-file=.env.staging-foundation scripts/import-curriculum-foundation.js --dry-run en 1
node --env-file=.env.staging-foundation scripts/import-curriculum-foundation.js --apply en 1
```

Lặp theo thứ tự `en 2`, `zh 1`, `zh 2`, `zh 3`. Chỉ có tác giả thì lưu nháp. Thêm `FOUNDATION_REVIEWER_ID` sau khi duyệt nội dung để mở mô-đun cho người học. Chỉ đặt `FOUNDATION_TEST_LEARNER_ID` khi cần ghi danh và giao đề ngay cho một tài khoản thử nghiệm trên staging. Chạy lại cùng gói giữ các ID và lượt làm đã có.

Để nghiệm thu bằng Android, chạy lớp `FoundationStagingApiTest` với URL HTTPS của API staging kết thúc bằng `/api/v2/` trong tham số `foundationApiUrl`. Truyền email và mật khẩu của tài khoản thử nghiệm qua `foundationEmail` và `foundationPassword`. Tài khoản cần có đủ 9 đề được giao và chưa bắt đầu đề nào. Test phát tệp nghe bằng Android MediaPlayer, tải WAV mẫu lên Supabase Storage qua URL ký và nộp cả 9 đề. Năm đề cuối mô-đun chờ chấm. Backend staging cần cấu hình `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` và bucket riêng tư `PRONUNCIATION_BUCKET` để nhận bài nói.
Triển khai container có thể đặt HOST=0.0.0.0. Khi chạy sau reverse proxy (Render, Nginx...) phải đặt `TRUST_PROXY` (số hop, ví dụ `1`, hoặc địa chỉ proxy tin cậy); nếu không, rate limit tính mọi người dùng là một IP. Không chấp nhận `true` vì client có thể giả IP.
Rate limit hiện lưu trong bộ nhớ; khi chạy nhiều instance cần shared store. Không tự chạy migration ở startup.

## Triển khai

- **Render:** `render.yaml` khai báo API (web), worker phát âm, worker thông báo, cron 5 phút (`job:games-expiry`, `job:assessment-expiry` và `job:assessment-purge`) và cron mỗi giờ (`job:media-cleanup`). Secret dùng `sync: false`: Render hỏi giá trị cho từng service khi tạo Blueprint lần đầu, sau đó sửa trong Dashboard. Worker và cron không có gói free. Migration vẫn chạy tay.

### Scheduler cho staging trên Supabase

Web Service staging có thể chạy mỗi batch job qua Supabase Cron. Trên Render, đặt `STAGING_SCHEDULER_SECRET` bằng một giá trị hex ngẫu nhiên 64 ký tự và dùng cùng giá trị trong `.env.render` của máy quản trị. Bật `PRONUNCIATION_GRADER=gemini` với khóa Gemini và `PUSH_PROVIDER=fcm` với bộ `FCM_*` trên Web Service tương ứng.

Từ repo backend, chạy `node scripts/configure-staging-scheduler.js --enable https://<staging>.onrender.com` sau khi deploy. Script dùng kết nối DB trong `.env.render`, kiểm tra các job đã bật trên API và tạo lịch mỗi phút. Nếu đường dẫn chứng chỉ trong Render khác máy quản trị, đặt `STAGING_DB_SSL_CA_PATH` tới CA tại máy trước khi chạy. Supabase chỉ gọi endpoint khi hàng đợi có việc, và ký từng request bằng secret trong Vault. Chạy lại `--enable` sau khi bật thêm provider. Dùng `--status` để xem lịch chạy và `--disable` để gỡ lịch.
- **Docker:** `docker build -t learning-backend .` rồi `docker run --env-file .env -p 3000:3000 learning-backend`. Cùng image chạy worker/job bằng lệnh khác, ví dụ `docker run --env-file .env learning-backend npm run worker:notifications`. Image không chứa `data/` (import từ điển chạy trên máy dev).
- **Kiểm tra TRUST_PROXY sau khi deploy:** tạm thêm route `app.get('/debug/ip', (req, res) => res.json({ ip: req.ip }))`, gọi từ máy mình và so với IP thật (ví dụ trang "what is my IP"). Sai thì tăng/giảm `TRUST_PROXY` một hop rồi thử lại; đúng thì gỡ route.

Tham khảo: https://expressjs.com/en/guide/error-handling/ và https://supabase.com/docs/guides/database/connecting-to-postgres\n

### OCR cho Tra cứu

`POST /api/v2/vocabulary/ocr` nhận yêu cầu đã đăng nhập, kiểm tra cờ `vocabulary` và `ocr` của ngôn ngữ và khóa học, sau đó gửi ảnh sang OCR Space. Endpoint nhận ảnh JPEG hoặc PNG dưới dạng Base64 thuần, tối đa 700 KiB trước khi mã hóa.

Cấu hình trên dịch vụ API. Đặt `OCR_BASE_URL=https://peguiinn-ocr-service.hf.space`, `OCR_PROVIDER=paddle` và `OCR_TIMEOUT_MS=30000`. Đặt `OCR_API_KEY` bằng đúng secret của Space. Chỉ lưu khóa trong môi trường của backend. Khởi động lại API sau khi đổi cấu hình.

### Chatbot học tập (AI)

Các endpoint `/api/v2/chat/*` (`/current`, `/sessions`, `/sessions/:sessionId/messages`) nhận yêu cầu đã đăng nhập, lưu phiên hội thoại và lịch sử tin nhắn trong schema `learning` (`learning_chat_sessions`, `learning_chat_messages`, migration `020_chatbot.sql`) và gọi Gemini để tạo phản hồi gia sư theo ngôn ngữ `zh`/`en` và `explanationLocale` của người học.

Cấu hình trên dịch vụ API: đặt `AI_PROVIDER=gemini`, `AI_API_KEY=<key>` (mặc định gọi Google AI Studio; đặt `AI_BASE_URL=https://aiplatform.googleapis.com` nếu dùng Vertex AI Express Mode), `AI_MODEL=gemini-3.1-flash-lite`. Có thể chỉnh `CHAT_RATE_LIMIT_MAX` (mặc định `20`/phút) và `CHAT_DAILY_MESSAGE_LIMIT` (mặc định `100` tin/24h/người học). Chỉ lưu `AI_API_KEY` trong môi trường của backend, không đưa vào Git hay Android.
