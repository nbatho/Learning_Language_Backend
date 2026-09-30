# Hướng dẫn tích hợp API cho frontend

## Trạng thái hiện tại

Chạy `npm start`, rồi mở [Swagger UI](http://127.0.0.1:3000/api-docs/) để tra cứu endpoint và thử request.

Backend đã mount **100 endpoint nghiệp vụ** theo hợp đồng [OpenAPI](openapi.yaml). Mỗi route kiểm tra đầu vào và quyền trước khi gọi controller. Các service vẫn là khung `TODO` nên request hợp lệ đi tới service sẽ nhận **501 NOT_IMPLEMENTED**. Không coi response 200 mô tả dưới đây là dữ liệu đang có thật. `/health` và `/health/ready` đã hoạt động.

Auth provider chưa được nối vào `src/server.js`. Endpoint riêng tư thiếu Bearer token trả 401; có token nhưng chưa có adapter xác minh trả 503 `AUTH_NOT_CONFIGURED`. Các endpoint công khai trong module auth đi tới service và trả 501 sau khi qua validation. Không gửi token giả hoặc tự giải mã JWT ở frontend.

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

`data` khác nhau cho từng endpoint; OpenAPI ghi chính xác kiểu và trường bắt buộc của từng response. Các endpoint tạo bản ghi hiện được controller cấu hình trả HTTP 200 sau khi service hoàn thiện; nếu cần 201 thì phải đổi controller và hợp đồng cùng lúc.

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

| HTTP | Ý nghĩa |
|---|---|
| 400 | JSON sai cú pháp |
| 401 | Thiếu Bearer token hoặc token không hợp lệ |
| 403 | Không đủ vai trò; kiểm tra sở hữu/nghiệp vụ sau này cũng có thể trả 403 |
| 404 | Không có route hoặc tài nguyên không tồn tại |
| 409 | Trùng `clientRequestId` với payload khác, xung đột version hoặc trạng thái |
| 413 | Body lớn hơn 1 MiB |
| 422 | Body, query hoặc path sai schema |
| 429 | Vượt giới hạn request |
| 501 | Route đã nối nhưng service chưa triển khai |
| 503 | Auth adapter hoặc database chưa sẵn sàng |

## Tra cứu hợp đồng từng endpoint

`docs/openapi.yaml` là nguồn chi tiết cho FE. Mỗi operation có HTTP method, path, `operationId`, vai trò cần thiết, query/path parameters, JSON body, schema `data` khi thành công và các lỗi. Các operation nghiệp vụ có `x-implementation-status: scaffold`. Request schema trong tài liệu được xuất từ cùng định nghĩa mà route dùng để validate.

| Module | Nhóm luồng |
|---|---|
| auth, users | Đăng ký/đăng nhập, hồ sơ, vai trò |
| courses, features, lessons | Danh mục khóa học, chức năng, bài học |
| exercises, practice | Bài tập từng câu/toàn bài và phiên luyện mobile |
| vocabulary, reviews, grammar, handwriting | Tra từ, SRS, ngữ pháp, nét chữ dự phòng |
| pronunciation, assessments, games | Phát âm, kiểm tra, trò chơi |
| planner, notifications, progress | Kế hoạch, nhắc học, thống kê |
| community | Nhóm và bài đăng; feature hiện đang tắt cho en/zh |

Các hàm nội bộ `checkLessonAccess`, `saveEvaluation`, `queueReminder`, `claimDeliveries` và `recordDeliveryResult` không phải endpoint cho FE.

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
- `handwriting` chưa có bảng stroke/attempt và bộ chấm, `pronunciation` chưa có bộ chấm thực. Response điểm trong OpenAPI chỉ là hợp đồng dự kiến.
- Cộng đồng hiện bị tắt bằng feature flags cho ngôn ngữ en/zh; route đã mount nhưng service phải từ chối đúng theo feature khi triển khai.
