# Phạm vi module

| Module | Phạm vi |
|---|---|
| auth | Đã triển khai: JWT, Google OAuth 2.0/PKCE, đăng ký/OTP, login, refresh rotation, logout, reset mật khẩu và liên kết Google. |
| users | Hồ sơ, tùy chọn cá nhân và vai trò. Luôn lấy userId từ token đã xác minh. |
| courses | Ngôn ngữ, chương trình, khóa học, mô-đun và enrollment. |
| features | Mã chức năng trong `feature-catalog.js`, bật/tắt theo JSON ở language/course. |
| lessons | Nội dung bài học, học liệu nghe/đọc, điều kiện mở bài và revision. |
| exercises | Nhận đáp án, chấm khách quan, lời giải; lưu attempt và tiến độ trong cùng transaction. |
| vocabulary | Tra từ Trung/Anh/nghĩa Việt, phiên âm, ví dụ, audio, chủ đề và từ theo chủ đề. |
| reviews | Flashcard và SRS: thẻ đến hạn, mức nhớ, lịch ôn, chống ghi trùng. |
| grammar | Điểm ngữ pháp theo ngôn ngữ/độ khó, ví dụ, bài tập và luyện lại câu sai. |
| handwriting | Đọc 214 bộ thủ từ database; hướng dẫn từng nét, điểm bắt đầu/kết thúc và đường đi; chỉ zh. |
| practice | Đề và hướng dẫn tự luyện Writing/Speaking; ghi nhận đã luyện, không tự tạo điểm. |
| pronunciation | Câu mẫu, audio đã xác nhận, tác vụ đánh giá phát âm, trạng thái, phản hồi và lịch sử. |
| assessments | Đề, phân công, phiên thi, hạn giờ, tự lưu/nộp bài, rubric, người chấm và yêu cầu xem lại. |
| games | Phiên ghép từ/trắc nghiệm nhanh; server kiểm soát thời gian, đáp án và điểm. |
| planner | Mục tiêu, múi giờ, khung rảnh, lập lịch nhiệm vụ, dời buổi và tạm dừng. |
| notifications | Tùy chọn, token thiết bị, outbox nhắc học, quiet hours, chống trùng và hủy nhắc. |
| progress | View tiến độ bài từ attempts/activities, phiên học và thống kê tuần/tháng; tách loại kết quả. |

## Quy ước

- routes → middleware → controller → service → repository → PostgreSQL.
- Mỗi module chỉ dùng 5 file ban đầu: controller, service, repository, routes và validation. Không tách thêm file helper hoặc controller phụ.
- Controller giữ nguyên mẫu cố định: gọi hàm service tương ứng với `{ user: req.user, input: req.validated }`, rồi `sendData(res, result)`. Endpoint mới bổ sung wrapper theo cùng mẫu trong controller của module; các hàm cũ giữ nguyên. Factory, dependency injection, cookie, redirect, validation và nghiệp vụ thuộc các tầng khác.
- Cookie/redirect/status HTTP được cấu hình ở route/middleware và response helper. Dependency service được scope theo app/request; service không nhận `req`/`res`.
- Service kiểm tra quyền sở hữu/enrollment/feature, điều phối nghiệp vụ và transaction.
- Repository dùng SQL tham số hóa và nhận cùng client trong một transaction.
- Validation kiểm tra dữ liệu đầu vào; kiểm tra liên bảng thuộc service/DB constraints.
- Module gọi service của module khác khi cần; không gọi controller của nhau.
- Không để client tự quyết định điểm, quyền hoặc userId của dữ liệu riêng tư.
- Nội dung theo ngôn ngữ/khóa; không nhân đôi toàn bộ backend cho HSK và IELTS.
- Handwriting dùng catalog bộ thủ offline, không thêm bảng hoặc lượt luyện; chỉ mở API hướng dẫn cho zh. Essay writing là kỹ năng viết và vẫn có ở IELTS.
- Stimuli nằm trong `lessons.content.stimuli`, examples trong `lexemes.attributes.examples`; DTO phải lọc transcript/đáp án trước khi trả client.
- Game answers nằm trong `game_sessions.answers`; khóa hàng session để nhận đáp án đầu và không trả key/snapshot nội bộ trước khi kết thúc.
- Availability và notification preferences là JSON của plan/user; validation các khung giờ, version và trạng thái ở service.
- API quản trị/người chấm đặt trong module liên quan và phải gắn authorize cùng kiểm tra phạm vi dữ liệu.
- Đã mount 96 route nghiệp vụ; handwriting chỉ giữ hai API GET hướng dẫn, bỏ API attempts. Contract request/response và quyền được khai báo tại `src/routes/contracts.js`, xuất ra `docs/openapi.yaml`. Xem [hướng dẫn bộ thủ](handwriting.md).
- Các hàm `checkLessonAccess`, `saveEvaluation`, `queueReminder`, `claimDeliveries` và `recordDeliveryResult` là luồng nội bộ/worker, không đăng ký thành endpoint HTTP công khai.
- Auth middleware dùng JWT ứng dụng, kiểm tra session/user/roles trong DB. Xem [auth/user](auth-users.md) để cấu hình Google OAuth và Resend.

Module community đã được loại khỏi backend và Swagger. Migration 009 xóa 5 bảng và feature flags liên quan; các migration cũ được giữ nguyên để bảo toàn lịch sử. Migration 011 thêm bảng hướng dẫn vẽ bộ thủ cho handwriting.
