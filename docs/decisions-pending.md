# Quyết định sản phẩm còn treo

> Mục 3, 4, 6 đã chốt ngày 26/11/2026 và đã có code (xem từng mục).

Cập nhật 26/11/2026. Các mục dưới đây là **chính sách**, không phải lỗi kỹ thuật. Code hiện chọn hành vi an toàn
nhất (không tự tạo điểm, không tự xóa dữ liệu, không cho làm lại) và ghi `TODO(policy)` tại chỗ. Mỗi mục nêu hành
vi hiện tại, các phương án và đề xuất. Sau khi chốt, sửa code ở đúng file được nêu và xóa TODO tương ứng.

## Bài kiểm tra (`src/modules/assessments/assessments.service.js`)

### 1. Người chấm không đọc được bài làm qua API
- **Hiện tại:** reviewer chấm rubric (`POST /attempts/{id}/rubric`) nhưng không có API nào trả bài viết hay link
  nghe bản ghi âm của học viên. Muốn chấm phải đọc thẳng database.
- **Phương án:** (a) thêm `GET /assessments/attempts/{id}/review` cho reviewer đang được phân công, trả câu hỏi,
  bài viết và signed URL tải ghi âm (hạn ngắn); (b) công cụ chấm nằm ngoài app (admin web) đọc DB.
- **Đề xuất:** (a). Đây là việc kỹ thuật nên làm ngay sau khi chốt mục 2; nó chặn toàn bộ luồng chấm tự luận.

### 2. Chọn người chấm
- **Hiện tại:** nộp bài xong, section writing/speaking ở `pending`; content_admin phải gọi `assignReviewer` thủ công.
  Mọi content_admin đang hoạt động đều phân công được cho mọi khóa (schema chưa có phạm vi theo khóa).
- **Phương án:** (a) giữ thủ công; (b) tự gán xoay vòng cho reviewer ít việc nhất khi nộp; (c) hàng đợi chung,
  reviewer tự nhận bài.
- **Đề xuất:** (c) khi có từ 2 reviewer trở lên; (a) đủ cho giai đoạn đầu.

### 3. Thi lại ✅ Đã chốt 26/11/2026
- **Đã chốt:** phương án (b). Thi lại khi trượt, tối đa `MAX_ATTEMPTS = 2` lượt mỗi assignment; lượt hết giờ vẫn tính
  (job hết giờ nộp thay), chỉ lượt `cancelled` không tính. Chỉ mở lượt mới khi lượt trước đã `graded` và không đạt,
  assignment còn `assigned` và chưa quá `due_at`.
- **API:** `Assignment` có `kind`, `attemptCount`, `maxAttempts`, `latestAttemptId`, `latestAttemptStatus`,
  `canRetake`; `AssessmentResult` có `assignmentId`, `canRetake` (chỉ đúng với lượt mới nhất).
### 4. Khi nào assignment `completed` ✅ Đã chốt 26/11/2026
- **Đã chốt:** phương án (b). Assignment chuyển `completed` khi có kết quả cuối của nó: lượt `graded` đạt, hoặc lượt
  `graded` cuối cùng khi đã hết lượt. Task planner gắn với assignment (`plan_task_id`) chuyển `completed` cùng
  transaction (`recordResult` → `completeAssignment`).
### 5. Section tự luận bỏ trống
- **Hiện tại:** section writing/speaking không có câu trả lời giữ `pending` mãi (rubric cần response để gắn điểm),
  nên lượt đó không bao giờ có kết quả cuối.
- **Phương án:** (a) tự chấm 0 cho section trống khi nộp; (b) cho reviewer chấm "không nộp".
- **Đề xuất:** (a).

### 6. Công bố điểm ✅ Đã chốt 26/11/2026
- **Đã chốt:** (b) cho bài cuối mô-đun, (a) cho bài định kỳ. `GET /attempts/{id}/result` với người học: bài
  `module_final` chưa `graded` trả mọi điểm section là `null` và `scoresHidden: true`; bài `periodic` hiện điểm
  section ngay khi chấm. Người chấm luôn thấy điểm.
### 7. Chấm `true_false_not_given`, `matching`, `short_answer`
- **Hiện tại:** không lưu được đáp án các loại này (`answerable=false` trong `GET /attempts/{id}/content`);
  section chứa chúng giữ `pending`.
- **Cần chốt:** định dạng đáp án gửi lên và định dạng khóa chấm trong `learning_exercise_keys.grading` cho từng
  loại (ví dụ matching: object `{leftId: rightId}`; short_answer: danh sách đáp án chấp nhận + chuẩn hóa hoa/thường,
  dấu câu). Đội nội dung cần đồng ý vì importer phải sinh đúng định dạng.

### 8. Thời gian giữ bài làm và bản ghi âm
- **Hiện tại:** `purge_after = final_graded_at + 90 ngày` được ghi nhưng **chưa có job nào purge**; bài viết và bản
  ghi âm bài kiểm tra được giữ vô thời hạn (job dọn media cố ý không xóa file còn gắn với câu trả lời chưa purge).
- **Phương án:** (a) thêm job purge theo `purge_after` (xóa `answer`/`media_id`, đặt `purged_at`, rồi job dọn
  media xóa file); (b) đổi thời hạn.
- **Đề xuất:** (a) với 90 ngày như schema, sau khi luồng yêu cầu xem lại điểm (7 ngày) đã đóng.

### 9. Rubric thiếu ID tiêu chí
- **Hiện tại:** rubric chỉ bắt buộc mảng 4 phần tử; chấm qua API cần mỗi tiêu chí có UUID. Rubric cũ không có ID
  sẽ trả 409 khi chấm.
- **Cần chốt (đội nội dung):** importer luôn sinh `{ id, name, descriptor }` cho mỗi tiêu chí.

## Kế hoạch học (`src/modules/planner/planner.service.js`)

### 10. Tham số xếp lịch tạm
- **Hiện tại:** nhắc trước giờ học 15 phút; 30 giây mỗi thẻ ôn; buổi ôn 5–30 phút; lưới giờ 5 phút.
- **Cần chốt:** các con số này (có thể cho người dùng chỉnh thời gian nhắc trong `notifications/preferences`).

### 11. Đổi múi giờ hoặc khung rảnh khi đã có task
- **Hiện tại:** task và nhắc đã tạo giữ nguyên thời điểm tuyệt đối; khung mới chỉ áp dụng cho lần generate/dời sau.
  Áp dụng cả khi resume sau tạm dừng.
- **Phương án:** (a) giữ nguyên; (b) tự xếp lại task tương lai nằm ngoài khung mới; (c) hủy task ngoài khung và
  để người học generate lại.
- **Đề xuất:** (b) cho task chưa bắt đầu trong 7 ngày tới, (a) cho phần còn lại.

### 12. Phạm vi xếp lịch
- **Hiện tại:** nhịp học không đổi theo `target_date`; không xếp bài kiểm tra và luyện phát âm; không xét bài
  tiên quyết ngoài thứ tự unit/position.
- **Cần chốt:** có xếp bài kiểm tra/phát âm vào lịch không, và tỉ lệ phút ôn tập/bài mới.

## Khác

### 13. Gộp `PATCH /users/me/preferences` vào `PATCH /users/me`
- Hai route gọi cùng một hàm. App đang dùng cả hai; gộp cần đổi app trước rồi mới gỡ route.

### 14. Luồng đăng nhập Google trên trình duyệt
- `GET /auth/google/authorize` và `/callback` chỉ cần nếu có bản web. App Android dùng `POST /auth/google`.
  Nếu không làm web: gỡ hai route, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` và bảng `learning_oauth_requests`.
