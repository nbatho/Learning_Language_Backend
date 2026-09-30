# Phạm vi module

| Module | Phạm vi |
|---|---|
| auth | Đăng ký, OTP, đăng nhập, refresh token, đăng xuất, khôi phục mật khẩu. |
| users | Hồ sơ, tùy chọn cá nhân và vai trò. Luôn lấy userId từ token đã xác minh. |
| courses | Ngôn ngữ, chương trình, khóa học, mô-đun và enrollment. |
| features | Mã chức năng trong `feature-catalog.js`, bật/tắt theo JSON ở language/course. |
| lessons | Nội dung bài học, học liệu nghe/đọc, điều kiện mở bài và revision. |
| exercises | Nhận đáp án, chấm khách quan, lời giải; lưu attempt và tiến độ trong cùng transaction. |
| vocabulary | Tra từ Trung/Anh/nghĩa Việt, phiên âm, ví dụ, audio, chủ đề và từ theo chủ đề. |
| reviews | Flashcard và SRS: thẻ đến hạn, mức nhớ, lịch ôn, chống ghi trùng. |
| grammar | Điểm ngữ pháp theo ngôn ngữ/độ khó, ví dụ, bài tập và luyện lại câu sai. |
| handwriting | Scaffold để mở rộng sau; bản 51 bảng chưa lưu stroke/lượt luyện và chưa bật feature. |
| practice | Đề và hướng dẫn tự luyện Writing/Speaking; ghi nhận đã luyện, không tự tạo điểm. |
| pronunciation | Câu mẫu, audio đã xác nhận, tác vụ đánh giá phát âm, trạng thái, phản hồi và lịch sử. |
| assessments | Đề, phân công, phiên thi, hạn giờ, tự lưu/nộp bài, rubric, người chấm và yêu cầu xem lại. |
| games | Phiên ghép từ/trắc nghiệm nhanh; server kiểm soát thời gian, đáp án và điểm. |
| planner | Mục tiêu, múi giờ, khung rảnh, lập lịch nhiệm vụ, dời buổi và tạm dừng. |
| notifications | Tùy chọn, token thiết bị, outbox nhắc học, quiet hours, chống trùng và hủy nhắc. |
| progress | View tiến độ bài từ attempts/activities, phiên học và thống kê tuần/tháng; tách loại kết quả. |
| community | Nhóm, thành viên, bài đăng, bình luận, báo cáo và nhật ký kiểm duyệt. |

## Quy ước

- routes → middleware → controller → service → repository → PostgreSQL.
- Controller đọc req.validated và req.user, không chứa SQL hoặc tính điểm.
- Service kiểm tra quyền sở hữu/enrollment/feature, điều phối nghiệp vụ và transaction.
- Repository dùng SQL tham số hóa và nhận cùng client trong một transaction.
- Validation kiểm tra dữ liệu đầu vào; kiểm tra liên bảng thuộc service/DB constraints.
- Module gọi service của module khác khi cần; không gọi controller của nhau.
- Không để client tự quyết định điểm, quyền hoặc userId của dữ liệu riêng tư.
- Nội dung theo ngôn ngữ/khóa; không nhân đôi toàn bộ backend cho HSK và IELTS.
- Handwriting scaffold chưa có bảng ở bản 51; essay writing là kỹ năng viết và vẫn có ở IELTS.
- Stimuli nằm trong `lessons.content.stimuli`, examples trong `lexemes.attributes.examples`; DTO phải lọc transcript/đáp án trước khi trả client.
- Game answers nằm trong `game_sessions.answers`; khóa hàng session để nhận đáp án đầu và không trả key/snapshot nội bộ trước khi kết thúc.
- Availability và notification preferences là JSON của plan/user; validation các khung giờ, version và trạng thái ở service.
- API quản trị/người chấm đặt trong module liên quan và phải gắn authorize cùng kiểm tra phạm vi dữ liệu.
- Controller, service và repository đã có hàm đặt tên theo nghiệp vụ để điền dần. Service/repository hiện ném lỗi 501. Đã mount 100 route nghiệp vụ; contract request/response và quyền được khai báo tại `src/routes/contracts.js`, xuất ra `docs/openapi.yaml`.
- Các hàm `checkLessonAccess`, `saveEvaluation`, `queueReminder`, `claimDeliveries` và `recordDeliveryResult` là luồng nội bộ/worker, không đăng ký thành endpoint HTTP công khai.
- Auth middleware hiện yêu cầu adapter verifyAccessToken. Chưa chọn Supabase Auth hay auth cũ; không có chế độ giả đăng nhập.
