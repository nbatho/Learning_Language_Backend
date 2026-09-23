# Database migrations

Chưa có migration nghiệp vụ và chưa tạo bảng trên Supabase.

- Chốt schema trước khi thêm migration; dùng tên có thứ tự như 001_learning_catalog.sql.
- Chọn một công cụ migration và lưu lịch sử áp dụng trong DB; không tự chạy migration khi API khởi động.
- Tách migration và seed. Không sửa migration đã triển khai.
- Giữ bảng v1 nếu kế thừa dữ liệu cũ; bảng mới dùng tiền tố learning_.
- Kiểm tra FK, unique key chống request trùng và index theo truy vấn thực tế.
- Nếu bật Supabase Data API, cấu hình grants/RLS trước khi đưa bảng vào sử dụng.
