# Phiên luyện tập trên mobile — migration 007

Cập nhật 29/09/2026. Đã áp dụng `007_mobile_practice.sql` lên Supabase của backend đang cấu hình. Schema `learning` khi đó có **53 bảng nghiệp vụ**, một view tiến độ và bảy migration. Migration 007 không xóa bảng hoặc dữ liệu cộng đồng. Cập nhật 03/10/2026: community đã loại khỏi sản phẩm; migration 009 gỡ bảng và feature flags, chưa áp dụng lên Supabase trong lần cập nhật này.

## Nội dung bài

Tiếng Anh và tiếng Trung dùng chung `learning_exercises`:

| Dạng | type | skill | answer gửi server |
|---|---|---|---|
| Sắp xếp từ/cụm từ | `ordering` | `writing` | Mảng ID ô từ, ví dụ `["t1","t2","t3"]` |
| Chọn từ còn thiếu | `multiple_choice` | `writing` | ID phương án, ví dụ `"option-b"` |

`options` chứa ID ổn định, text và pinyin tùy chọn cho zh; `guidance` chứa gợi ý tiếng Việt. Không tách chữ Trung dựa vào dấu cách. `learning_exercise_keys.grading` chứa `acceptedSequences` cho ordering hoặc `answer` là option ID cho multiple_choice, cùng `explanation`. Đây là hợp đồng JSON cho importer/service; SQL không tự kiểm tra ngữ nghĩa hoặc tự chấm điểm.

## Hai bảng mới

- `learning_practice_sessions`: người học, khóa, bài, revision, request/hash, danh sách câu bắt buộc, trạng thái và thời điểm. Trigger lấy toàn bộ câu khách quan từ bài published; client không chọn tập con để hoàn thành sớm. Ngân hàng kiểm tra bị từ chối. Một người có tối đa một phiên đang mở cho cùng bài.
- `learning_practice_answers`: đáp án, kết quả do server chấm, phản hồi và request/hash từng câu. Chỉ thêm lịch sử, không sửa/xóa. `retry_of_answer_id` trỏ đến câu trả lời trước trong cùng phiên và exercise. Mỗi câu có một đáp án đầu; luyện lại tạo chuỗi riêng.

Phiên hỗ trợ các câu khách quan hiện có trong bài, gồm nghe/đọc/ngữ pháp nếu học liệu phối hợp nhiều kỹ năng. Hai dạng luyện viết dùng `skill=writing`; tự luận và Speaking có luồng riêng. Quan hệ lesson → course → language phân tách en/zh.

## Hoàn thành và điểm

Trigger khóa hàng phiên trước khi ghi câu trả lời. Chưa đủ đáp án đầu của mọi câu bắt buộc thì phiên còn `in_progress`. Đáp án đầu cuối cùng tự chuyển sang `completed`. Luyện lại sau hoàn thành vẫn được lưu nhưng không đổi điểm lần đầu. Phiên `abandoned` không nhận thêm đáp án.

View `learning_lesson_progress` kết hợp các lượt nộp toàn bài cũ và phiên mobile đã hoàn thành. Phiên dở có `attempt_count=0`, `completed_at=NULL` nếu chưa có lượt hoàn thành trước đó; không xóa thành tích cũ khi mở phiên mới. Điểm phiên bằng số đáp án đầu đúng/tổng câu bắt buộc.

Luồng batch `learning_attempts.kind='lesson'` vẫn dùng được, nhưng trigger mới bắt buộc đủ exercise ID duy nhất của bài. Một câu đơn lẻ không được ghi như một bài hoàn thành. Không ghi thêm lesson attempt tổng hợp cho phiên mobile vì view đã đọc phiên đó, nếu không sẽ đếm đôi. Lịch sử trước 007 được giữ nguyên, không tự diễn giải lại.

## Hợp đồng API cần triển khai

Schema đã triển khai; route và validation đã nối, service vẫn là khung 501:

1. `POST /api/v2/practice/sessions`: lessonId, contentVersion, clientRequestId; service cần xác thực enrollment, feature, quyền học và tạo/khôi phục phiên đang mở. Trả session ID, exercise IDs, trạng thái và kết quả đã nộp; không lộ đáp án câu chưa làm.
2. `POST /api/v2/exercises/:exerciseId/attempts`: sessionId, contentVersion, value, clientRequestId và retryOfAnswerId nếu luyện lại. Lấy user từ token; service cần tìm session theo id và user, validate option/token IDs, chấm bằng khóa đáp án riêng, rồi ghi `learning_practice_answers`; client không gửi `is_correct` hoặc điểm.
3. Dùng `learning_requests` để replay response với cùng hash; payload khác cùng request trả 409. Bắt xung đột UNIQUE cho câu đã trả lời và phiên đang mở. Kiểm tra quyền trước khi replay.
4. Trả answerId, correct, câu hoàn chỉnh, giải thích và tiến độ. Analytics dùng đáp án đầu; tách độ chính xác cấu trúc câu khỏi điểm bài viết rubric và band/cấp HSK.

Auth adapter, tiên quyết/feature, validator học liệu, chấm đáp án và thống kê theo kỹ năng còn phải nối trong backend. PostgreSQL qua `pg` không biết danh tính HTTP; FK không thay thế kiểm tra chủ sở hữu. Không mở schema cho Supabase client roles.

Room vẫn là thiết kế chưa triển khai: `LessonDraft` giữ câu hiện tại/lựa chọn/thứ tự token. Khi nối API, cần lưu sessionId, answerId và clientRequestId/payload riêng từng thao tác, tách retry mạng khỏi luyện lại. SQL local chưa được thay đổi trong lần cập nhật Supabase này.

## Lịch sử tắt cộng đồng ở migration 007

007 đặt `languages.capabilities.features.community=false` cho en/zh và `courses.feature_flags.community=false` ở các khóa tương ứng, giữ các bảng cộng đồng tại thời điểm đó. Sau cập nhật 03/10/2026, seed chỉ chứa 12 tính năng còn lại, backend không hỗ trợ community và migration 009 xóa các bảng cùng flag cũ.

## Kiểm chứng

- `npm run check`: đạt; `npm run test:db`: 17/17; `npm test`: 32/32. Kiểm tra nâng cấp có dữ liệu, kết quả cũ, snapshot/revision, sai khóa/ngôn ngữ, request trùng, retry và chống hoàn thành sớm.
- Supabase: bảy checksum khớp, 53 bảng; community=false cho en/zh; anon/authenticated không có quyền schema hoặc hai bảng mới.
- Smoke trực tiếp en/zh trong transaction: câu đầu chưa hoàn thành; batch thiếu câu bị từ chối; đủ hai câu mới hoàn thành; retry không thay điểm đầu. Fixture đã rollback; users/courses/practice_sessions/practice_answers đều bằng 0 sau thử.
- Chưa kiểm thử tải nhiều kết nối hoặc tích hợp Android/API; đây không phải nghiệm thu luồng người học hoàn chỉnh.
