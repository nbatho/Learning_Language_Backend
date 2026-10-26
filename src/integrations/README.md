# External integrations

Đặt adapter email OTP, Storage, TTS, đánh giá phát âm và push tại đây.
Credentials chỉ đọc từ cấu hình server. Mỗi adapter cần timeout, lỗi có kiểu và chính sách retry phù hợp.
Auth gửi OTP/reset qua Resend và xác minh Google bằng thư viện chính thức; các adapter nằm trong `auth-providers.js`. Hàm hỗ trợ JWT, mật khẩu và context nằm trong `modules/auth/auth.helpers.js`; các luồng Google/OTP nằm trong `modules/auth/auth.service.js`. Supabase được dùng làm PostgreSQL qua pg. `storage.js` nối Supabase Storage qua REST (signed upload URL, đọc metadata, xóa object) cho audio phát âm; cần `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `PRONUNCIATION_BUCKET`, thiếu thì trả 503. TTS/push còn chưa nối.
