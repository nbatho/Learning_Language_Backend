# Database migrations

Đã có 14 migration. Năm file đầu tạo thiết kế 65 bảng; `006_simplify_to_51.sql` bỏ 14 bảng phụ và tạo view tiến độ. Migration 007 thêm hai bảng luyện tập; 008 thêm hồ sơ và 5 bảng auth. Xem [auth/user](../docs/auth-users.md) và [phiên luyện mobile](../docs/mobile-practice.md).

Migration 009 gỡ 5 bảng community cùng feature flags; 010 bổ sung nguồn import của nghĩa từ. Migration 011 thêm bảng hướng dẫn vẽ bộ thủ, đưa schema về **54 bảng nghiệp vụ + 1 view + bảng lịch sử migration**. Import riêng bằng `npm run db:seed:radicals -- --apply`; xem [handwriting](../docs/handwriting.md).

Migration 012 cho phép `audio/wav` trong `learning_media_objects.content_type` (audio phát âm gửi Azure Speech phải là WAV PCM 16 kHz mono); không thêm bảng, giữ `audio/mp4`/`audio/aac` cho media bài kiểm tra.

Migration 013 chỉ sửa dữ liệu: đưa `normalized_pronunciation` của từ zh về khóa tìm pinyin của CC-CEDICT (bỏ dấu thanh, khoảng trắng, nháy; `ü` → `u`) mà API dùng để tra phiên âm. Chỉ đổi các khóa chưa đúng dạng đó (từ import khóa học, ví dụ `你好`: `ni hao` → `nihao`); không thêm bảng hay cột.

Migration 014 chỉ thêm 3 index cho planner: task theo khóa và giờ bắt đầu (`GET /planner/tasks`), task theo kế hoạch và giờ bắt đầu (ngân sách tuần), kế hoạch theo user và khóa ở mọi trạng thái. Không đổi dữ liệu.

Migration 015 phục vụ worker thông báo: `learning_device_tokens.token` cho phép NULL và chỉ unique khi khác NULL (thiết bị thu hồi bỏ token để đăng ký lại được), CHECK trạng thái bật/thu hồi, cột `session_id` gắn phiên đăng nhập; `learning_notification_events.error_code` lưu lý do skip/hủy/lỗi; index lịch sử nhắc theo user và delivery theo event. Không thêm bảng.

- Xem [thiết kế và ERD](../docs/database-design.md), [từ điển dữ liệu](../docs/database-dictionary.md).
- Chạy `npm run db:migrations` để liệt kê file, không kết nối database.
- Chạy `npm run test:db` để kiểm thử toàn bộ SQL trong PostgreSQL tạm/PGlite.
- Chọn DATABASE_URL hoặc đủ năm DB_* đúng môi trường và TLS; `npm run db:migrate -- --apply` mới thực thi.
- Runner lưu checksum SHA-256 trong `learning.schema_migrations`, khóa advisory, áp dụng tất cả file đang chờ trong một transaction. Không tự chạy khi API khởi động.
- Không sửa các migration đã áp dụng. Đã xác nhận đủ 001–011 trên Supabase ngày 12/10/2026. Migration 006 là bước chuyển để database cũ và mới cùng đạt schema 51 bảng; nếu có dữ liệu luyện chữ, grammar nhiều-nhiều, JSON trùng ID hoặc progress không thể tái tạo, 006 từ chối và rollback để xử lý dữ liệu trước.
- Tách migration và seed. Không sửa migration đã triển khai.
- Bảng mới dùng schema learning và tiền tố learning_. Migration 008 giữ nguyên hồ sơ/danh tính/vai trò cũ, không tạo tài khoản quản trị mặc định.
- Kiểm tra FK, unique key chống request trùng và index theo truy vấn thực tế.
- Không thêm learning vào Supabase Exposed schemas. Nếu đổi sang direct-client, cần migration grants/RLS riêng.
- SQL dùng SET LOCAL, phải nằm trong transaction; ưu tiên runner thay vì copy từng đoạn vào SQL Editor.
- Rollback bằng phiên bản ứng dụng/route và forward migration; không tự DROP bảng có dữ liệu.
