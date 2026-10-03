# External integrations

Đặt adapter email OTP, Storage, TTS, đánh giá phát âm và push tại đây.
Credentials chỉ đọc từ cấu hình server. Mỗi adapter cần timeout, lỗi có kiểu và chính sách retry phù hợp.
Auth gửi OTP/reset qua Resend và xác minh Google bằng thư viện chính thức; các adapter nằm trong `auth-providers.js`. Hàm hỗ trợ JWT, mật khẩu, context và luồng Google/OTP bổ sung nằm trong `shared/auth.js`; `modules/auth/auth.service.js` giữ nguyên 7 hàm gốc và chỉ triển khai trong TODO. Mỗi module vẫn có 5 file. Supabase được dùng làm PostgreSQL qua pg; storage/TTS/push còn chưa nối.
