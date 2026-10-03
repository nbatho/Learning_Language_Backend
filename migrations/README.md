# Database migrations

Đã có 9 migration. Năm file đầu tạo thiết kế 65 bảng; `006_simplify_to_51.sql` bỏ 14 bảng phụ và tạo view tiến độ. Migration 007 thêm hai bảng luyện tập, đã áp dụng lên Supabase ngày 29/09/2026 với 53 bảng. Migration 008 bổ sung các trường hồ sơ và 5 bảng auth; schema sau 008 có **58 bảng nghiệp vụ + 1 view + bảng lịch sử migration**. 008 đã kiểm thử trong PGlite, chưa tự áp dụng lên Supabase. Xem [auth/user](../docs/auth-users.md) và [phiên luyện mobile](../docs/mobile-practice.md).

Migration `009_remove_community.sql` gỡ 5 bảng community cùng feature flags, đưa schema hiện tại về **53 bảng nghiệp vụ**. 009 chưa áp dụng lên Supabase; sao lưu dữ liệu community cần giữ trước khi chạy. Audit, requests và thông báo được giữ nguyên.

- Xem [thiết kế và ERD](../docs/database-design.md), [từ điển dữ liệu](../docs/database-dictionary.md).
- Chạy `npm run db:migrations` để liệt kê file, không kết nối database.
- Chạy `npm run test:db` để kiểm thử toàn bộ SQL trong PostgreSQL tạm/PGlite.
- Chọn DATABASE_URL hoặc đủ năm DB_* đúng môi trường và TLS; `npm run db:migrate -- --apply` mới thực thi.
- Runner lưu checksum SHA-256 trong `learning.schema_migrations`, khóa advisory, áp dụng tất cả file đang chờ trong một transaction. Không tự chạy khi API khởi động.
- Không sửa 001–007 khi đã áp dụng; 006 là migration tiến tới để database cũ và mới cùng đạt schema 51 bảng. Nếu có dữ liệu luyện chữ, grammar nhiều-nhiều, JSON trùng ID hoặc progress không thể tái tạo, 006 từ chối và rollback để xử lý dữ liệu trước.
- Tách migration và seed. Không sửa migration đã triển khai.
- Bảng mới dùng schema learning và tiền tố learning_. Migration 008 giữ nguyên hồ sơ/danh tính/vai trò cũ, không tạo tài khoản quản trị mặc định.
- Kiểm tra FK, unique key chống request trùng và index theo truy vấn thực tế.
- Không thêm learning vào Supabase Exposed schemas. Nếu đổi sang direct-client, cần migration grants/RLS riêng.
- SQL dùng SET LOCAL, phải nằm trong transaction; ưu tiên runner thay vì copy từng đoạn vào SQL Editor.
- Rollback bằng phiên bản ứng dụng/route và forward migration; không tự DROP bảng có dữ liệu.
