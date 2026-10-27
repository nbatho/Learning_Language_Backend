# Background jobs

Nơi triển khai worker xử lý phát âm, thông báo, hết giờ kiểm tra và dọn media.
Tách entrypoint worker khi triển khai; không dùng setInterval trong từng API instance.

- `pronunciation-worker.js` (`npm run worker:pronunciation`, thêm `-- --once` để chạy một vòng): lấy lượt `pending` bằng `FOR UPDATE SKIP LOCKED` + lease `claim_until`, commit rồi mới tải audio và gọi bộ chấm, ghi kết quả qua `saveEvaluation` (chỉ khi còn giữ lease). Lỗi tạm thời retry tối đa 3 lần (60s/300s/900s); lượt treo được thu hồi; audio hết hạn → `failed` `MEDIA_EXPIRED`; lượt kết thúc thì xóa file ghi âm. Bộ chấm `none` chỉ dọn dẹp, không tạo điểm. Chạy song song với API, có thể nhiều instance. Cấu hình: `PRONUNCIATION_GRADER`, `AZURE_SPEECH_*`, `PRONUNCIATION_WORKER_*` trong `.env.example`.
- Chưa có: worker thông báo, hết giờ kiểm tra, dọn media `pending` chưa từng được nộp.
Dùng outbox/queue bền vững, khóa claim, idempotency, retry giới hạn và trạng thái thất bại rõ ràng.
