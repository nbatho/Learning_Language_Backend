# Seed data

`001_reference_data.sql` chứa zh/en và cấu hình 12 feature hiện hành cùng cờ `community=false` của dữ liệu cũ trong `learning_languages.capabilities.features`.
Chạy `npm run db:seed -- --apply` sau migration vào đúng cấu hình database. Seed dùng transaction;
chạy lại chỉ bổ sung danh mục `features` nếu ngôn ngữ chưa có, giữ cấu hình đã sửa. Không có tài khoản admin/mật khẩu mặc định.

Curriculum, khóa và học liệu phải có nguồn, checksum thật, revision và người duyệt trước khi publish;
chưa seed nội dung chưa thẩm định hoặc dữ liệu demo giả làm nội dung chính thức.
