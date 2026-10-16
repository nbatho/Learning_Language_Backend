# Đưa schema `learning` lên Supabase

Hướng dẫn này áp dụng cho [7 migration](../migrations/README.md) và cấu hình backend hiện tại. Năm file đầu tạo schema cũ; file 006 chuyển dữ liệu về **51 bảng nghiệp vụ, 1 view tiến độ**, thêm một bảng `schema_migrations`. Seed riêng thêm ngôn ngữ zh/en và 13 tính năng trong JSON, chưa thêm khóa học, học liệu hoặc tài khoản. Project Supabase hiện kết nối đã áp dụng đủ sáu migration và seed ngày 23/09/2026; ngày 29/09/2026 đã bổ sung 007, đạt 53 bảng và 7 migration, tắt community cho en/zh. Xem [luyện tập mobile](mobile-practice.md). Các bước dưới đây dùng để tái lập trên database mới hoặc vận hành về sau.

## 1. Lấy thông số kết nối

Trong Supabase Dashboard của **đúng project đích**, mở **Connect** và chọn một cách kết nối:

- **Direct connection** khi máy chạy migration hỗ trợ IPv6 hoặc project có IPv4 add-on. Đây là lựa chọn Supabase khuyên dùng cho migration.
- **Session pooler** khi máy chỉ có IPv4. Chọn session mode, thường là cổng 5432. Tránh dùng transaction pooler cổng 6543 cho runner này vì runner giữ một transaction, advisory lock và nhiều câu SQL trên cùng connection.

Sao chép chính xác host, port, database, username từ chuỗi ở Connect. Username direct thường là `postgres`; username session pooler có dạng `postgres.<project-ref>`. Không tự ghép hostname pooler từ region. Mật khẩu là database password của project, không phải anon key, service role key hay mật khẩu tài khoản người học. [Tài liệu kết nối Supabase](https://supabase.com/docs/guides/database/connecting-to-postgres).

## 2. Điền `.env` của backend

Mở PowerShell:

```powershell
Set-Location D:\Project\Learning_Language_Backend
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Sửa **file `.env` trong thư mục backend** theo mẫu. Giá trị trong dấu `<...>` là chỗ giữ chỗ; thay bằng giá trị được Supabase cung cấp, không giữ dấu `<`/`>`:

```dotenv
NODE_ENV=development
HOST=127.0.0.1
PORT=3000
DATABASE_URL=
DB_POOL_MAX=5
DB_SSL=true
DB_SSL_CA_PATH=
CORS_ORIGINS=http://localhost:5173
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX=120
DB_HOST=<HOST_TRONG_CONNECT>
DB_PORT=5432
DB_NAME=postgres
DB_USER=<USERNAME_TRONG_CONNECT>
DB_PASSWORD=<DATABASE_PASSWORD>
```

Điền `DB_PORT`, `DB_NAME`, `DB_USER` theo Connect nếu khác mẫu. Khi dùng năm trường riêng, `DB_PASSWORD` là mật khẩu nguyên bản, **không URL-encode**. Nếu có `#`, khoảng trắng hoặc ký tự làm `dotenv` đọc sai, đặt mật khẩu trong dấu nháy và kiểm tra cách escape theo nội dung thực tế; đừng in mật khẩu ra terminal. `DATABASE_URL` phải để rỗng khi dùng năm trường riêng. Backend cũng hỗ trợ cách ngược lại: điền `DATABASE_URL` và để rỗng cả năm trường `DB_*` kết nối; khi đó phải URL-encode ký tự đặc biệt trong mật khẩu.

`NODE_ENV`, `HOST`, `PORT` là cấu hình HTTP server. `DB_POOL_MAX=5` là tối đa năm kết nối từ một process. `CORS_ORIGINS` ghi URL thuần, không có cú pháp Markdown; nó không dùng cho kết nối database. `DB_SSL=true` giữ xác minh chứng chỉ. `DB_SSL_CA_PATH` chỉ điền đường dẫn tuyệt đối đến CA tải từ Database Settings/SSL Configuration khi cần. Không đổi thành `DB_SSL=false` để vượt lỗi chứng chỉ. [Tài liệu SSL Supabase](https://supabase.com/docs/guides/platform/ssl-enforcement).

`.env` được Git bỏ qua; không đưa thông tin này vào Android hoặc commit. Khi có nhiều dự án Supabase, kiểm tra project ref/host trong Connect trước khi chạy `--apply`.

## 3. Kiểm tra trước khi ghi dữ liệu

```powershell
npm ci
npm run check
npm run test:db
npm run db:migrations
npm run db:check
```

`test:db` dùng PostgreSQL tạm trong bộ nhớ; `db:migrations` chỉ in tên/checksum file. `db:check` mới dùng thông tin `.env` để `SELECT 1` trên Supabase; kết quả mong đợi là `Database connection OK.`. Chạy các lệnh từ **thư mục backend**, không phải thư mục Android.

Nếu project đích đã có dữ liệu quan trọng, kiểm tra backup và khả năng khôi phục trước khi chạy. Supabase mô tả backup theo gói và cách xuất logical backup cho Free plan trong [Database Backups](https://supabase.com/docs/guides/platform/backups). Migration chỉ tác động schema `learning`; file 006 bỏ 14 bảng phụ của phiên bản cũ sau khi chuyển dữ liệu. Không DROP hoặc đổi tên bảng v1.

## 4. Áp migration và seed

```powershell
npm run db:migrate -- --apply
npm run db:seed -- --apply
```

Runner chạy bảy migration theo thứ tự trong một transaction, giữ advisory lock và lưu SHA-256 vào `learning.schema_migrations`. Runner chỉ chạy file chưa áp dụng: nếu đã có 001–006, chỉ chạy 007. Lỗi sẽ rollback cả nhóm chưa commit; nếu chạy lại mà không có file mới sẽ báo database đã cập nhật. Không sửa một migration đã áp dụng; tạo file migration số tiếp theo cho thay đổi mới. Seed có thể chạy lại và không ghi đè cấu hình đã tồn tại. Migration 006 dừng an toàn nếu gặp dữ liệu luyện chữ hoặc quan hệ grammar/progress không thể chuyển tự động; xem [quy tắc chuyển đổi](database-design.md#21-rút-từ-65-còn-51-bảng).

Migration không tự chạy khi khởi động API. Đừng paste từng file SQL rời vào SQL Editor vì mỗi file dùng `SET LOCAL`, cần transaction, và cách đó không ghi lịch sử/checksum của runner.

## 5. Xác nhận trong Supabase SQL Editor

```sql
SELECT count(*) AS business_tables
FROM pg_tables
WHERE schemaname = 'learning' AND tablename LIKE 'learning_%';

SELECT name, applied_at
FROM learning.schema_migrations
ORDER BY name;

SELECT code, name
FROM learning.learning_languages
ORDER BY code;

SELECT count(*) AS courses
FROM learning.learning_courses;
```

Sau cả hai lệnh apply, kỳ vọng: **53** bảng nghiệp vụ, **7** migration, ngôn ngữ `en`/`zh`, và **0** khóa học nếu DB mới. Nếu đã có khóa/học liệu, dữ liệu tương thích sẽ được chuyển và số course giữ nguyên. View `learning.learning_lesson_progress` không được tính vào 53 bảng. Schema `learning` được giữ ngoài Supabase Exposed schemas; Android dùng API Express. Database migration không tự tạo đăng nhập, OTP, API nghiệp vụ hoặc Room DAO.

## 6. Lỗi thường gặp

| Hiện tượng | Kiểm tra |
|---|---|
| 503 `SERVICE_UNAVAILABLE` "Database connection is not configured." hoặc invalid environment | Điền đủ cả năm trường DB_* hoặc chỉ DATABASE_URL. Không điền một phần hay cả hai cách cùng lúc. |
| Timeout/DNS/network | Đối chiếu host/port ở Connect. Direct cần IPv6 hoặc IPv4 add-on; máy IPv4 dùng Session pooler. Kiểm tra mạng/firewall. |
| Authentication failed | Username khác giữa direct và pooler; dùng database password, không dùng API key. Nếu mật khẩu chứa `#`, kiểm tra cách ghi trong `.env`. |
| Certificate verification failed | Giữ DB_SSL=true; tải CA đúng project và gán DB_SSL_CA_PATH nếu cần. |
| Permission denied khi tạo schema/bảng | Chạy migration bằng database user có quyền DDL cho project đích. Tài khoản runtime quyền tối thiểu cần cấu hình riêng sau khi schema ổn định. |
| Migration báo checksum khác | File migration đã áp dụng bị sửa hoặc bạn đang trỏ nhầm database. Đối chiếu `schema_migrations` và project; không xóa lịch sử để chạy lại. |

`db:check`/`db:migrate` cố ý không in credential hoặc nội dung SQL lỗi ra terminal. Xem [thiết kế database](database-design.md) để hiểu quyền, ràng buộc và phần service còn cần làm.
