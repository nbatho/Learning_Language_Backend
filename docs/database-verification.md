# Kiểm chứng thiết kế database

## Cập nhật ngày 29/09/2026 — migration 007

- JavaScript syntax: đạt; npm test: 32/32; npm run test:db: 17/17.
- Thêm practice_sessions và practice_answers; schema đạt 53 bảng nghiệp vụ, 1 view, 7 migration. Giữ các bảng cộng đồng và dữ liệu cũ.
- Supabase: 7 checksum khớp mã nguồn, community=false cho en/zh; anon/authenticated không có quyền schema hoặc hai bảng mới.
- Smoke trực tiếp en/zh bằng transaction luôn rollback: thiếu câu không hoàn thành; batch thiếu câu bị từ chối; đủ câu mới hoàn thành; retry giữ điểm lần đầu. Sau rollback xác nhận 0 users, 0 courses, 0 practice_sessions, 0 practice_answers.
- Kiểm thử nâng cấp với dữ liệu trên PGlite giữ attempt/progress cũ và nhóm cộng đồng; seed không bật lại tính năng.
- Chưa thử tải đồng thời nhiều kết nối; API/Android chưa tích hợp. Xem [hợp đồng và phạm vi](mobile-practice.md).

## Kết quả lịch sử ngày 23/09/2026

Ngày: 23/09/2026. Môi trường kiểm thử tự động: Node.js 26.3.0 trên Windows; PGlite 0.5.8 cho PostgreSQL trong bộ nhớ; node:sqlite cho schema Android. Bộ test không kết nối Supabase hoặc database thật; kiểm tra Supabase riêng được ghi cuối tài liệu.

| Kiểm tra | Kết quả |
|---|---|
| npm run check | Đạt — cú pháp JavaScript |
| npm test | 27/27 đạt: 10 test schema, 1 test nâng cấp 65→51 với dữ liệu, 1 test feature catalog, 1 test cấu hình Supabase và 14 test nền tảng backend |
| 6 migration PostgreSQL | Áp dụng thành công; kết quả 51 bảng nghiệp vụ, 1 view tiến độ và 1 bảng lịch sử migration |
| Nâng cấp dữ liệu có sẵn | Giữ stimulus, ví dụ, grammar, feature flag, giờ rảnh, cài đặt nhắc, đáp án game, kiểm duyệt và tiến độ. Dừng/rollback nếu có dữ liệu luyện chữ chưa được chuyển |
| Migration chạy lại | Không áp dụng lại; từ chối checksum khác; lỗi SQL rollback cả nhóm đang chờ |
| Seed zh/en + features | Chạy hai lần thành công, không nhân đôi |
| FK và UNIQUE | Chặn liên kết chéo ngôn ngữ/khóa/user; trùng request, thẻ, version; active plan/session trùng |
| Publication và kiểm tra | Chặn sửa bài/đáp án published, thiếu bốn kỹ năng, sửa response sau submit, rubric sai, tổng điểm khi chưa đủ phần |
| Quyền dữ liệu | Role không được cấp quyền không đọc được schema learning; delivery không gắn thiết bị của user khác |
| SQLite local | Tạo schema thành công; cùng exercise nhưng khác account giữ nháp riêng; xóa account dọn đúng nháp; giữ receipt hủy thiết bị; từ chối FK account không tồn tại |
| Từ điển dữ liệu | Sinh từ catalog database đã migrate, không viết tay kiểu/constraint |

Giới hạn: PGlite chỉ có một kết nối; chưa kiểm thử race hai session PostgreSQL thật, tải đồng thời trên Supabase, RLS direct-client, worker/provider, upload/retention thực tế, hay Room Entity/DAO. Các API nghiệp vụ vẫn là scaffold. Đây là kiểm chứng schema và kết nối cơ bản, không phải nghiệm thu toàn bộ chức năng trong báo cáo.

Sau khi cấu hình CA và session pooler 5432, `npm run db:check` kết nối Supabase thành công. Đã chạy `npm run db:migrate -- --apply` (001–006) và `npm run db:seed -- --apply` trên schema `learning` đang trống. Truy vấn đọc lại xác nhận 51 bảng nghiệp vụ, 1 view, 6 lịch sử migration, ngôn ngữ en/zh và 0 khóa học. Không in giá trị kết nối hoặc mật khẩu khi kiểm tra.

Đối chiếu [test database](../tests/database.test.js) và [thiết kế chi tiết](database-design.md).
