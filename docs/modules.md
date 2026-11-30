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
| chat | Chatbot học tập kết nối AI (Gemini), quản lý phiên hội thoại và lưu lịch sử tin nhắn theo người học. |

## Cấu trúc module

Luồng request: contract → router (authenticate → authorize → validate) → controller → service → repository → PostgreSQL.

```text
modules/<name>/
  <name>.contract.js     # Route, quyền, schema request/response, status — nguồn cho router và Swagger
  <name>.controller.js   # Lớp HTTP mỏng: mỗi route = một hàm (req, res) cùng tên handler
  <name>.service.js      # Nghiệp vụ: mỗi route = một hàm cùng tên, nhận { user, input }
  <name>.repository.js   # Khi module có SQL. Mỗi truy vấn = một hàm export fn(params, db = getPool())
  <name>.helpers.js      # Tùy chọn. Logic thuần cần tách riêng — xem auth.helpers.js
```

1. **Routes và validation không viết tay.** `src/routes/build-router.js` đọc contract, gắn authenticate/authorize/validate
   rồi gọi `controller[handler](req, res)`. `npm run api:docs` sinh Swagger từ cùng contract nên hai bên luôn khớp.
2. **Controller** chỉ làm việc HTTP: lấy `req.user` + `req.validated`, gọi service cùng tên, rồi `sendData(res, result)`
   (status lấy từ contract, mặc định 200). Cookie, redirect, header đặc biệt đặt ở controller — xem
   `googleAuthorize`/`googleCallback` trong `auth.controller.js`. Không đặt nghiệp vụ hay SQL ở controller.
   Controller chỉ export đúng các handler có trong contract (kiểm tra bởi `tests/contracts.test.js`).
3. **Thêm endpoint** = một dòng `get/post/...` trong `<name>.contract.js` + một hàm cùng tên trong controller và service,
   rồi chạy `npm run api:docs`. Module mới: tạo contract, controller, service rồi thêm vào `src/routes/contracts.js`
   và `src/routes/index.js`.
4. **Service** không nhận `req`/`res`. Service kiểm tra quyền sở hữu/enrollment/feature, điều phối nghiệp vụ và transaction.
   `input` có `params`, `query`, `body` đã qua validation.
   Lỗi nghiệp vụ ném bằng helper trong `shared/errors/app-error.js`: `notFound`, `forbidden`, `conflict`,
   `validationError`, `unauthorized`, `badRequest`, `unavailable`. Mã lỗi suy ra từ HTTP status (mỗi status một mã,
   xem [bảng lỗi](api-guide.md)); không tự đặt mã riêng — chi tiết đặt trong `message`. Controller không `try/catch`;
   `middlewares/error-handler.js` chuyển lỗi thành response.
5. **Repository** gồm các hàm export nhỏ, giống service: `export async function lockCard(params, db = getPool())`.
   Service gọi `import * as repository from './x.repository.js'` rồi `repository.lockCard({ ... })`; trong transaction
   truyền client làm tham số cuối: `repository.lockCard({ ... }, client)`. Truy vấn phụ hoặc đoạn SQL lặp lại thì tách
   thành hàm/hằng không export trong cùng file (ví dụ `findApprovedMeanings`, `COURSE_COLUMNS`). Luôn dùng SQL tham số
   hóa (`$1, $2`), không nối chuỗi dữ liệu người dùng.
6. **Ranh giới module:** cần dữ liệu của module khác thì gọi hàm export từ *service* của module đó (có thể nhận `db`
   để chạy trong transaction của mình, ví dụ `exercises.getAccessibleLesson`, `users.findProfile`).
   Không import repository của module khác. Ngoại lệ: `features/feature-catalog.js` và schema trong `*.contract.js`.
7. **Code dùng chung từ 2 module trở lên** đặt ở `src/shared/` (ví dụ `idempotency.js` cho `clientRequestId`,
   `contract.js` cho builder schema). Code chỉ một module dùng thì để trong module đó.
8. **Import tĩnh** ở đầu file. Chỉ dùng `await import()` khi phải phá vòng import và ghi lý do.
9. **Module chưa triển khai** chỉ cần contract, controller và service gọi `notImplemented(...)`; tạo repository khi bắt đầu viết SQL.
10. **Định dạng code** bằng Prettier (`.prettierrc.json`: nháy đơn, rộng 120). Chạy `npm run format` trước khi commit;
   `npm run format:check` để kiểm tra.

## Quy ước nghiệp vụ

- Validation trong contract chỉ kiểm tra hình dạng dữ liệu; kiểm tra liên bảng thuộc service/DB constraints.
- Ghi chống trùng: dùng `createRequestLog(client)` trong transaction; không đổi `seed` của `requestUuid` cho scope đã có.
- Không để client tự quyết định điểm, quyền hoặc userId của dữ liệu riêng tư.
- Nội dung theo ngôn ngữ/khóa; không nhân đôi toàn bộ backend cho HSK và IELTS.
- Handwriting dùng catalog bộ thủ offline, không thêm bảng hoặc lượt luyện; chỉ mở API hướng dẫn cho zh. Essay writing là kỹ năng viết và vẫn có ở IELTS.
- Stimuli nằm trong `lessons.content.stimuli`, examples trong `lexemes.attributes.examples`; DTO phải lọc transcript/đáp án trước khi trả client.
- Game answers nằm trong `game_sessions.answers`; khóa hàng session để nhận đáp án đầu. Mỗi câu trả `answer` đã nhận; `correctId` chỉ trả khi phiên `completed`/`expired`. Phiên kết thúc ghi một `learning_activities` kind `game` (metadata: mode, status, score, correctCount, questionCount); phiên bỏ dở được chốt khi người chơi bắt đầu lượt mới hoặc bởi `npm run job:games-expiry`.
- Availability và notification preferences là JSON của plan/user; validation các khung giờ, version và trạng thái ở service.
- API quản trị/người chấm đặt trong module liên quan và phải gắn authorize cùng kiểm tra phạm vi dữ liệu.
- Đã mount 98 route nghiệp vụ; handwriting chỉ giữ hai API GET hướng dẫn, bỏ API attempts. Contract request/response và quyền được khai báo trong `modules/<name>/<name>.contract.js` (gộp tại `src/routes/contracts.js`), xuất ra `docs/openapi.yaml`. Xem [hướng dẫn bộ thủ](handwriting.md).
- Hàm service không có trong contract (`checkLessonAccess`, `saveEvaluation`, `dispatchEvents`, `claimDeliveries`, `recordDeliveryResult`, `finalizeEvents`, `revokeSessionDevices`, `getAccessibleLesson`, `findProfile`...) là luồng nội bộ/worker, không thành endpoint HTTP.
- Auth middleware dùng JWT ứng dụng, kiểm tra session/user/roles trong DB. Xem [auth/user](auth-users.md) để cấu hình Google OAuth và Resend.

Module community đã được loại khỏi backend và Swagger. Migration 009 xóa 5 bảng và feature flags liên quan; các migration cũ được giữ nguyên để bảo toàn lịch sử. Migration 011 thêm bảng hướng dẫn vẽ bộ thủ cho handwriting.
