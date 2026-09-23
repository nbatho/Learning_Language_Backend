# Learning_Language_Backend

Khung backend Node.js (>=22), Express 5, JavaScript ES Modules và PostgreSQL trên Supabase qua pg.
Backend dùng chung cho tiếng Trung/HSK và tiếng Anh/IELTS, chia theo module nghiệp vụ.

## Chạy local

```powershell
cd D:\Project\Learning_Language_Backend
npm install
Copy-Item .env.example .env
npm run dev
```

Chỉ copy .env khi chưa có file. Server mặc định tại http://127.0.0.1:3000.

- GET /health: 200 khi process đang chạy; không cần database.
- GET /health/ready: kiểm tra SELECT 1; trả 503 nếu chưa cấu hình/kết nối được DB.
- /api/v2: nơi mount các module. Chưa có endpoint nghiệp vụ được triển khai; URL này và các router rỗng trả 404.
- Đã có middleware bảo mật, CORS allowlist, rate limit, request ID, validation, xử lý lỗi và shutdown.
- Auth mới có hợp đồng adapter xác minh token và middleware phân quyền. Chưa có đăng ký/đăng nhập, cấp token hay kết nối Supabase Auth.

## Kết nối Supabase PostgreSQL

1. Lấy PostgreSQL connection string từ mục Connect của Supabase. Dùng direct connection khi môi trường hỗ trợ, hoặc session pooler khi cần IPv4 cho server chạy lâu dài.
2. Gán DATABASE_URL trong .env; URL-encode ký tự đặc biệt trong mật khẩu. Không đưa credential vào Git hoặc Android.
3. Giữ DB_SSL=true. Nếu cần CA riêng, tải database CA từ Supabase và đặt đường dẫn vào DB_SSL_CA_PATH. Không tắt kiểm tra certificate để chữa lỗi kết nối.
4. Chạy npm run db:check. Script chỉ SELECT 1, không tạo/sửa bảng.

TLS được quản lý tập trung bởi DB_SSL/DB_SSL_CA_PATH; pool bỏ các tham số SSL trong URL để tránh ghi đè cấu hình xác minh.
DB_SSL=false chỉ dành cho PostgreSQL local không có TLS. Dùng tài khoản DB với quyền tối thiểu khi triển khai.
Supabase Data API/RLS cần cấu hình riêng nếu cho client truy cập trực tiếp; kết nối SQL không tự mang danh tính người dùng Android.
Schema và migration nghiệp vụ chưa được tạo. Các thư mục migrations/ và seeds/ có hướng dẫn triển khai tiếp.

## Cấu trúc

```text
src/
  app.js                    # Cấu hình Express, không mở port khi import
  server.js                 # Listen và graceful shutdown
  config/env.js             # Đọc và kiểm tra biến môi trường
  database/                 # Pool PostgreSQL và transaction helper
  middlewares/              # Auth, quyền, validation, request ID, lỗi
  modules/<feature>/        # routes, controller, service, repository, validation
  modules/health/           # Module mẫu hoạt động đầy đủ
  routes/index.js           # Mount các module tại /api/v2
  integrations/             # Adapter dịch vụ ngoài (chưa triển khai)
  jobs/                     # Worker nền (chưa triển khai)
  shared/                   # AppError, response và logger
docs/                       # Phạm vi module và OpenAPI cho API đã có
migrations/                 # Migration sau khi chốt schema
seeds/                      # Dữ liệu khởi tạo sau khi có schema
scripts/                    # Kiểm tra cú pháp và kết nối DB
tests/                      # Kiểm tra nền tảng HTTP và transaction
```

Các module: auth, users, courses, features, lessons, exercises, vocabulary, reviews, grammar,
handwriting, practice, pronunciation, assessments, games, planner, notifications, progress, community.
Xem docs/modules.md để biết phạm vi và quy ước.

## Thêm một endpoint

1. Định nghĩa schema đầu vào tại <module>.validation.js.
2. Viết SQL có tham số tại repository. Dùng createRepository(client) khi service mở transaction.
3. Viết service kiểm tra quyền và nghiệp vụ; thay hàm execute mẫu.
4. Controller nhận req.validated/req.user, gọi service và sendData.
5. Đăng ký route kèm authenticate(adapter), authorize(...) và validate(schema) khi phù hợp.
6. Thêm OpenAPI và kiểm thử hành vi thực tế.

Adapter auth phải xác minh token thực sự (chữ ký, hạn, issuer, audience), trả { id, roles } từ nguồn tin cậy;
token không hợp lệ trả null hoặc ném AppError(401, ...). Lỗi nhà cung cấp cần ánh xạ thành AppError(503, ...).
Không mount controller riêng tư trước khi có adapter. Middleware thiếu adapter luôn từ chối truy cập.

Các thao tác nộp bài/SRS cần transaction và unique key chống ghi trùng. Mọi query trong transaction phải dùng cùng client.
Chưa có hệ thống đánh giá chữ viết/phát âm: không tự tạo điểm giả cho phần chưa triển khai.

## Kiểm tra

```powershell
npm run check
npm test
npm run db:check
```

Tests dùng dependency giả có kiểm soát, không kết nối Supabase thật. db:check cần DATABASE_URL và môi trường mạng phù hợp.
Triển khai container có thể đặt HOST=0.0.0.0. Chỉ cấu hình trust proxy sau khi xác nhận hạ tầng reverse proxy.
Rate limit hiện lưu trong bộ nhớ; khi chạy nhiều instance cần shared store. Không tự chạy migration ở startup.

Tham khảo: https://expressjs.com/en/guide/error-handling/ và https://supabase.com/docs/guides/database/connecting-to-postgres
