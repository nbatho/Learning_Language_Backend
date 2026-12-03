# Hướng dẫn tích hợp API cho frontend

## Trạng thái hiện tại

Chạy `npm start`, rồi mở [Swagger UI](http://127.0.0.1:3000/api-docs/) để tra cứu endpoint và thử request.

Backend đã mount **103 endpoint nghiệp vụ** theo hợp đồng [OpenAPI](openapi.yaml). Auth/user, vocabulary, reviews, progress, handwriting, lessons và planner đã triển khai; các module còn lại trả **501 NOT_IMPLEMENTED** sau validation và xác thực. `/health` và `/health/ready` đã hoạt động. Xem [hướng dẫn auth/user](auth-users.md) cho cấu hình xác thực.

Server đã nối bộ xác minh JWT chữ ký/issuer/audience/hạn, phiên đang hoạt động và vai trò từ database. Endpoint riêng tư thiếu hoặc sai token trả 401; thiếu JWT secret trả 503 `SERVICE_UNAVAILABLE`. Google OAuth và Resend có biến cấu hình riêng trong `.env.example`.

## Quy ước chung

| Mục | Quy ước |
|---|---|
| Base URL local | `http://127.0.0.1:3000` |
| Prefix nghiệp vụ | `/api/v2` |
| Content-Type cho body | `application/json` |
| Xác thực | `Authorization: Bearer <accessToken>` trừ endpoint auth công khai |
| ID | UUID dạng chuỗi, ví dụ `550e8400-e29b-41d4-a716-446655440000` |
| Thời gian | ISO 8601 UTC có offset, ví dụ `2026-09-30T08:00:00Z` |
| Ngày | `YYYY-MM-DD` |
| Ngôn ngữ | `en` hoặc `zh` |
| Danh sách phân trang | `{ "items": [...], "nextCursor": string | null }`; `limit` từ 1 đến 100 |
| Chống gửi trùng | `clientRequestId` là chuỗi không rỗng tối đa 128 ký tự; giữ nguyên ID và payload khi retry mạng |
| Điểm | Do server tính, số từ 0 đến 100; client không gửi `score`, `correct` hay `userId` cho thao tác của chính mình |

Mọi response thành công dự kiến có dạng:

```json
{
  "data": { "id": "550e8400-e29b-41d4-a716-446655440000", "status": "completed" },
  "requestId": "67f27d11-53d3-4ea2-8eb4-5c90555ea874"
}
```

`data` khác nhau cho từng endpoint; OpenAPI ghi kiểu và trường bắt buộc của từng response. Đăng ký trả 201; Google authorize trả 302; các operation auth/user còn lại trả 200 khi thành công.

Response lỗi:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid request data.",
    "details": [{ "field": "body.lessonId", "message": "Invalid UUID" }]
  },
  "requestId": "67f27d11-53d3-4ea2-8eb4-5c90555ea874"
}
```

Mỗi HTTP status chỉ có **một** `code`. Client xử lý theo `status`/`code`; `message` mô tả cụ thể lỗi (để hiển thị/log),
không dùng `message` để rẽ nhánh logic.

| HTTP | `code` | Ý nghĩa |
|---|---|---|
| 400 | `BAD_REQUEST` | JSON sai cú pháp |
| 401 | `UNAUTHORIZED` | Thiếu/sai token, sai mật khẩu, OTP/refresh/reset token hoặc Google token không hợp lệ |
| 403 | `FORBIDDEN` | Thiếu vai trò, chưa xác minh email, chưa ghi danh, bài bị khóa, chức năng đang tắt |
| 404 | `NOT_FOUND` | Không có route hoặc tài nguyên không tồn tại (hay người dùng không được thấy) |
| 409 | `CONFLICT` | Trùng `clientRequestId` với payload khác, xung đột version, trạng thái hoặc tài khoản đã tồn tại |
| 413 | `PAYLOAD_TOO_LARGE` | Body lớn hơn 1 MiB |
| 422 | `VALIDATION_ERROR` | Body, query hoặc path sai schema, hoặc dữ liệu không hợp lệ theo nghiệp vụ; `details` liệt kê field |
| 429 | `TOO_MANY_REQUESTS` | Vượt giới hạn request |
| 500 | `INTERNAL_ERROR` | Lỗi không mong đợi của server |
| 501 | `NOT_IMPLEMENTED` | Route đã nối nhưng service chưa triển khai |
| 503 | `SERVICE_UNAVAILABLE` | JWT/Google/email/database chưa cấu hình hoặc tạm thời không dùng được |

## Tra cứu hợp đồng từng endpoint

`docs/openapi.yaml` là nguồn chi tiết cho FE. Mỗi operation có HTTP method, path, `operationId`, vai trò, query/path parameters, JSON body, schema `data` và các lỗi. Module đã triển khai có `x-implementation-status: implemented`; module còn lại có `scaffold`. Request schema được xuất từ cùng định nghĩa mà route dùng để validate.

| Module | Nhóm luồng |
|---|---|
| auth, users | Đăng ký/đăng nhập, hồ sơ, vai trò |
| courses, features, lessons | Danh mục khóa học, chức năng, bài học |
| exercises, practice | Bài tập từng câu/toàn bài và phiên luyện mobile |
| vocabulary, reviews, grammar, handwriting | Tra từ, SRS, ngữ pháp, hướng dẫn bộ thủ (chỉ zh) |
| pronunciation, assessments, games | Phát âm, kiểm tra, trò chơi |
| planner, notifications, progress | Kế hoạch, nhắc học, thống kê |

Các hàm nội bộ `checkLessonAccess`, `saveEvaluation`, `dispatchEvents`, `claimDeliveries`, `recordDeliveryResult`, `finalizeEvents` và `revokeSessionDevices` không phải endpoint cho FE.

Thông báo (Android): sau đăng nhập và mỗi khi FCM token đổi gọi `POST /notifications/devices` với `installationId` cố định của bản cài; khi logout server tự thu hồi thiết bị của phiên. Push là FCM data-only, `data` gồm `eventKey`, `eventId`, `type`, `taskId`, `userId`, `scheduledAt`, `expiresAt`: app tự dựng thông báo, bỏ qua nếu `userId` không phải tài khoản đang đăng nhập và chỉ hiện mỗi `eventKey` một lần. Nhắc rơi vào giờ yên lặng hoặc vượt 3 nhắc/ngày bị bỏ qua (`skipped`), không dời.

## Ví dụ luồng luyện bài trên mobile

Các ví dụ dưới đây mô tả **response dự kiến sau khi service được triển khai**.

### 1. Mở hoặc khôi phục phiên

`POST /api/v2/practice/sessions`

```json
{
  "lessonId": "550e8400-e29b-41d4-a716-446655440001",
  "contentVersion": 2,
  "clientRequestId": "mobile-open-lesson-001"
}
```

```json
{
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440002",
    "lessonId": "550e8400-e29b-41d4-a716-446655440001",
    "contentVersion": 2,
    "status": "in_progress",
    "exerciseIds": ["550e8400-e29b-41d4-a716-446655440003"],
    "answeredExerciseIds": [],
    "correctCount": 0,
    "totalCount": 1
  },
  "requestId": "67f27d11-53d3-4ea2-8eb4-5c90555ea874"
}
```

Server lấy người dùng từ token, kiểm tra ghi danh/tiên quyết/feature và quyết định danh sách câu bắt buộc. Client không chọn bớt câu.

### 2. Lấy câu hỏi

`GET /api/v2/exercises/550e8400-e29b-41d4-a716-446655440003`

```json
{
  "data": {
    "id": "550e8400-e29b-41d4-a716-446655440003",
    "lessonId": "550e8400-e29b-41d4-a716-446655440001",
    "type": "ordering",
    "skill": "writing",
    "prompt": "Sắp xếp các ô thành câu đúng",
    "options": [
      { "id": "t1", "text": "我" },
      { "id": "t2", "text": "学习" },
      { "id": "t3", "text": "中文" }
    ],
    "guidance": "Chọn các ô theo thứ tự"
  },
  "requestId": "67f27d11-53d3-4ea2-8eb4-5c90555ea874"
}
```

Response câu hỏi không chứa `answer`, `acceptedSequences`, `correct` hoặc khóa chấm. Với `multiple_choice`, `value` nộp lên là ID phương án dạng chuỗi; với `ordering`, `value` là mảng ID ô từ. FE không tách chữ Trung bằng dấu cách.

### 3. Nộp một câu

`POST /api/v2/exercises/550e8400-e29b-41d4-a716-446655440003/attempts`

```json
{
  "sessionId": "550e8400-e29b-41d4-a716-446655440002",
  "contentVersion": 2,
  "value": ["t1", "t2", "t3"],
  "clientRequestId": "mobile-answer-001"
}
```

```json
{
  "data": {
    "answerId": "550e8400-e29b-41d4-a716-446655440004",
    "sessionId": "550e8400-e29b-41d4-a716-446655440002",
    "exerciseId": "550e8400-e29b-41d4-a716-446655440003",
    "correct": true,
    "completedSentence": "我学习中文",
    "explanation": "Đây là thứ tự chủ ngữ, động từ, tân ngữ.",
    "answeredCount": 1,
    "totalCount": 1,
    "sessionStatus": "completed"
  },
  "requestId": "67f27d11-53d3-4ea2-8eb4-5c90555ea874"
}
```

Khi retry do mạng, FE gửi lại **cùng** `clientRequestId` và payload. Khi người học chủ động luyện lại, FE tạo request ID mới và gửi `retryOfAnswerId`. Đáp án luyện lại không đổi điểm lần đầu.

## Những trường hợp cần lưu ý

- ID user luôn đến từ token đã xác minh. Không thêm `userId` vào body các API cá nhân.
- Role trong schema hiện là `learner`, `content_admin`, `reviewer`. Route quản trị yêu cầu `content_admin`; chấm rubric yêu cầu `reviewer`. Service vẫn phải kiểm tra quyền trên tài nguyên cụ thể.
- Giờ yên lặng dùng `HH:mm`, múi giờ dùng tên IANA như `Asia/Ho_Chi_Minh`; validation hiện mới kiểm tra kiểu/độ dài, quy tắc thời gian thực thuộc service.
- `handwriting` có [hướng dẫn 214 bộ thủ](handwriting.md), chỉ `zh`, không mở API attempt hoặc chấm nét. `pronunciation` được chấm bởi Gemini qua worker riêng (`npm run worker:pronunciation`). Điểm do AI ước lượng nên chỉ mang tính tham khảo, không phải điểm thi chính thức.
- **Định dạng ghi âm phát âm:** Android ghi **WAV PCM 16 kHz, mono, 16-bit, tối đa 30 giây** (giới hạn của bộ chấm), ví dụ bằng `AudioRecord` rồi ghi header WAV 44 byte. 30 giây ≈ 1 MB. Sai định dạng → lượt `failed` với `AUDIO_FORMAT_UNSUPPORTED`.
- Upload audio phát âm (**đã triển khai**, lưu trên Supabase Storage bucket private):
  1. `POST /pronunciation/media` với `contentType: "audio/wav"`, `sizeBytes` (≤ 10 MiB), `durationMs` (≤ 30000), `consent: true`, `clientRequestId` → 201, media `pending`, `uploadUrl` có hạn khoảng 2 giờ. Media hết hạn sau 24 giờ; tối đa 10 media `pending` mỗi người (vượt → 429). Gửi lại cùng `clientRequestId` nhận lại media cũ với `uploadUrl` mới.
  2. Android `PUT` file gốc lên `uploadUrl`, header `Content-Type` đúng loại đã khai báo; không gửi Bearer token của API.
  3. `POST /pronunciation/media/:mediaId/complete` → `ready` nếu kích thước và loại file khớp; lệch → `rejected` (file bị xóa, xin upload mới). Chưa upload → 409, có thể gọi lại sau.
  4. `POST /pronunciation/attempts` với `taskId`, `mediaId` đã `ready`, `clientRequestId` → **202**, lượt ở `pending`. Mỗi bản ghi âm chỉ nộp một lần (nộp lại → 409); gửi lại cùng `clientRequestId` nhận lại lượt cũ, cùng ID nhưng khác `taskId`/`mediaId` → 409. Media chưa `ready` hoặc hết hạn → 409, media của người khác → 404.
- Câu mẫu và lượt phát âm (**đã triển khai**):
  - `GET /pronunciation/tasks?lessonId=` liệt kê câu mẫu đã duyệt theo thứ tự bài tập; `GET /pronunciation/tasks/:taskId` lấy một câu. Cùng điều kiện như bài học (đã phát hành, đã ghi danh, qua bài tiên quyết → 404/403) và tính năng `pronunciation` phải bật cho khóa/ngôn ngữ (tắt → 403). `sampleAudioUrl` trả nguyên giá trị đã import.
  - `GET /pronunciation/attempts/:attemptId` và `GET /pronunciation/attempts?taskId=` (mới nhất trước, `cursor` lấy từ `nextCursor`) chỉ trả lượt của chính người dùng.
  - Vòng đời lượt: `pending` → `processing` (worker đang chấm) → `completed` hoặc `failed`. Khi `completed`: `score` = `metrics.overall`, `metrics` gồm `overall`/`accuracy`/`fluency`/`completeness` (0–100), `wordFeedback` từng từ (tiếng Trung: từng chữ Hán; `none`, `mispronunciation`, `omission`, `insertion`), `transcript` là câu bộ chấm nghe được. `completeness` = tỉ lệ từ trong câu mẫu không bị bỏ sót; `overall` = 60% `accuracy` + 20% `fluency` + 20% `completeness`. Lỗi tạm thời được thử lại tối đa 3 lần (lượt vẫn `pending`, `errorCode` = `null`). Android hiển thị "đang chấm" và tải lại (`GET /attempts/:attemptId`), không tự suy ra điểm.
  - Khi chưa cấu hình bộ chấm (`PRONUNCIATION_GRADER=none`) hoặc worker không chạy, lượt giữ `pending` và không có điểm; audio hết hạn sau 24 giờ thì lượt chuyển `failed` (`MEDIA_EXPIRED`).
  - File ghi âm bị xóa khỏi Storage ngay khi lượt kết thúc (`completed`/`failed`); chỉ giữ transcript và điểm.
  - `errorCode` khi `failed`:

    | errorCode | Ý nghĩa | Android nên |
    |---|---|---|
    | `NO_SPEECH` | Không nghe thấy lời nói (im lặng, ồn, sai ngôn ngữ) | Mời ghi âm lại |
    | `AUDIO_FORMAT_UNSUPPORTED` | Không phải WAV PCM 16 kHz mono 16-bit | Sửa bộ ghi âm |
    | `AUDIO_TOO_LONG` | Dài hơn 30 giây | Ghi ngắn hơn |
    | `AUDIO_REJECTED` | Bộ chấm từ chối file audio | Ghi âm lại |
    | `MEDIA_EXPIRED` | Audio hết hạn 24 giờ trước khi kịp chấm | Ghi âm và nộp lại |
    | `MEDIA_MISSING` | Không tìm thấy file trên Storage | Ghi âm và nộp lại |
    | `GRADER_UNAVAILABLE` | Bộ chấm lỗi sau 3 lần thử lại | Thử lại sau |
    | `EVALUATION_TIMEOUT` | Worker không hoàn tất sau nhiều lần | Thử lại sau |
    | `INVALID_EVALUATION` | Bộ chấm trả kết quả không hợp lệ sau 3 lần thử lại (không lưu điểm) | Thử lại sau |
    | `LANGUAGE_UNSUPPORTED` | Ngôn ngữ chưa hỗ trợ chấm | Ẩn tính năng |
- Cộng đồng hiện bị tắt bằng feature flags cho ngôn ngữ en/zh; route đã mount nhưng service phải từ chối đúng theo feature khi triển khai.


### V?ng ??i k? ho?ch h?c

Planner đã triển khai, không trả scaffold 501. Prefix: `/api/v2/planner`.
- `POST /plans/:courseId/cancel` v? `/complete`: body `{ "planId": "UUID", "expectedVersion": 1 }`. Cancel gi? l?ch s? v? h?y task c?n l?ch c?ng nh?c h?c; complete y?u c?u kh?ng c?n scheduled/missed v? ?? c? task.
- `DELETE /plans/:courseId`: c?ng body, ch? x?a draft ch?a c? task; k? ho?ch c? l?ch s? tr? 409 v? c?n d?ng cancel.
- `POST /tasks/:taskId/skip` v? `/cancel`: body `{ "expectedVersion": 1 }` theo scheduleVersion. Ch? x? l? scheduled/missed thu?c k? ho?ch active/paused, kh?ng ?p d?ng assessment. Kh?ng thay ??i k?t qu? b?i h?c.
