# Kiểm chứng thiết kế database

Ngày: 23/09/2026. Môi trường: Node.js 26.3.0 trên Windows; PGlite 0.5.8 cho PostgreSQL trong bộ nhớ; node:sqlite cho schema Android. Không kết nối Supabase hoặc database thật.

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

Giới hạn: PGlite chỉ có một kết nối; chưa kiểm thử race hai session PostgreSQL thật, cấu hình Supabase, RLS direct-client, tải đồng thời, worker/provider, upload/retention thực tế, hay Room Entity/DAO. Các API nghiệp vụ vẫn là scaffold. Đây là kiểm chứng schema, không phải nghiệm thu toàn bộ chức năng trong báo cáo.

`npm run db:check` với `.env` hiện có không kết nối được database đích, nên chưa áp dụng 006 lên Supabase. Không in giá trị kết nối hoặc mật khẩu khi kiểm tra.

Đối chiếu [test database](../tests/database.test.js) và [thiết kế chi tiết](database-design.md).
