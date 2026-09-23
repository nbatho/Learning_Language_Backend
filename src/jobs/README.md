# Background jobs

Nơi triển khai worker xử lý phát âm, thông báo, hết giờ kiểm tra và dọn media.
Chưa có job được khởi chạy. Tách entrypoint worker khi triển khai; không dùng setInterval trong từng API instance.
Dùng outbox/queue bền vững, khóa claim, idempotency, retry giới hạn và trạng thái thất bại rõ ràng.
