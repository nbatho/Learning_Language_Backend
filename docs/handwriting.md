# Hướng dẫn vẽ bộ thủ tiếng Trung

Module `handwriting` gồm contract, service và repository. API đọc hướng dẫn vẽ 214 bộ thủ Khang Hy từ `learning.learning_radical_guides`, chỉ dành cho `zh`.

## API

Cả hai endpoint yêu cầu Bearer token hợp lệ và ngôn ngữ `zh` đang bật trong `learning_languages`. Học liệu tra cứu chung không cần ghi danh khóa học.

| Endpoint | Request | Kết quả |
| --- | --- | --- |
| `GET /api/v2/handwriting/guides` | `languageCode=zh`, `limit` 1–100 (mặc định 20), `cursor` tùy chọn | `{ items, nextCursor }`, tóm tắt theo số bộ 1–214 |
| `GET /api/v2/handwriting/guides/:character` | Dạng gốc, ký hiệu Unicode hoặc biến thể không nhập nhằng; `languageCode=zh` tùy chọn | Bộ thủ và các bước vẽ theo thứ tự |

`cursor` là số bộ cuối trang, ví dụ `20`; trang sau dùng `cursor=20`. Trang cuối có `nextCursor: null`. Ngôn ngữ khác `zh` trả 422 ở cả hai API.

```http
GET /api/v2/handwriting/guides?languageCode=zh&limit=20
Authorization: Bearer <access-token>

GET /api/v2/handwriting/guides/%E6%B0%B4?languageCode=zh
Authorization: Bearer <access-token>
```

Response chỉ chứa thông tin nhận diện bộ thủ và hướng dẫn vẽ; không chứa nghĩa, pinyin hoặc chữ ví dụ. Danh sách không chứa đường nét. `guideId` là UUID ổn định của hàng trong database.

Biến thể được tra về dạng gốc: `氵` trả hướng dẫn `水`, `讠` trả `言`, `龙` trả `龍`. `character` luôn cho biết dạng thực sự được vẽ; `strokeCount` là số nét của dạng đó. `月` ưu tiên bộ 74. `阝` có thể là `邑` hoặc `阜`, nên cần dùng dạng gốc; truy vấn nhập nhằng trả 404.

## Vẽ từng bước

Mỗi phần tử `strokes` là một nét và một bước vẽ:

| Trường | Cách sử dụng |
| --- | --- |
| `order` | Thứ tự nét, bắt đầu từ 1 |
| `nextOrder` | Nét cần vẽ tiếp; `null` khi hoàn thành |
| `instruction` | Hướng dẫn đặt bút, đi theo đường và nhấc bút |
| `startPoint` | Điểm đặt bút `[x, y]`, bằng điểm đầu của `median` |
| `median` | Các điểm dẫn đường theo đúng hướng viết; nối lần lượt từ đầu đến cuối |
| `endPoint` | Điểm kết thúc `[x, y]`, bằng điểm cuối của `median` |
| `path` | Đường bao SVG của nét, dùng làm mẫu chữ |

Ví dụ bộ `水`: nét 1 → nhấc bút → nét 2 → nhấc bút → nét 3 → nhấc bút → nét 4 → hoàn thành. Trong mỗi nét, bắt đầu ở `startPoint`, đi qua `median[1]`, `median[2]`… đến `endPoint`. Giữ bút liên tục trong một nét, kể cả khi đổi hướng; nhấc bút giữa hai nét.

Frontend có thể hiển thị số bước ở điểm bắt đầu, vẽ mũi tên dọc `median`, chạy animation dọc đường này và tô `path` của các nét đã hoàn thành. Không nối điểm kết thúc nét trước với điểm bắt đầu nét sau bằng một đường vẽ.

Tất cả tọa độ dùng cùng hệ Hanzi Writer. Với SVG:

```html
<svg viewBox="0 0 1024 1024">
  <g transform="scale(1, -1) translate(0, -900)">
    <!-- path, median, startPoint và endPoint cùng nằm trong group này. -->
  </g>
</svg>
```

Dùng `coordinateSystem.viewBox`/`transform` từ response. Với canvas chưa transform: `screenX = x * width / 1024`, `screenY = (900 - y) * height / 1024`. Không đảo Y thêm nếu renderer đã áp dụng transform. Thứ tự nét theo nguồn Hanzi Writer/Make Me a Hanzi cho cách viết tại Trung Quốc.

## Database và bảo trì

[Migration 011](../migrations/011_radical_guides.sql) tạo bảng hướng dẫn, ràng buộc chỉ `zh`, số bộ duy nhất 1–214 và số nét khớp mảng nét. [Catalog](../data/handwriting/radical-guides.json) là đầu vào import; checksum và giấy phép nằm trong [sources.json](../data/handwriting/sources.json); request đọc database, không đọc JSON hoặc gọi mạng.

```powershell
npm run db:migrate -- --apply
npm run db:seed:radicals -- --apply
```

Import xác minh checksum, schema, đủ 214 bộ, thứ tự nét và điểm đầu/cuối trước khi ghi. Toàn bộ import dùng một transaction. Chạy lại cập nhật cùng 214 hàng, không tạo bản sao. Import không đổi trạng thái ngôn ngữ hoặc feature flags. Database phải có hàng `zh` trước khi import.

Ngày 12/10/2026, migration 011 và import đã chạy thành công trên Supabase đang cấu hình. Đã đọc lại đủ 214 hàng, tổng 1.216 nét và đối chiếu khớp toàn bộ catalog, đồng thời kiểm tra service danh sách và chi tiết `水` với database thật.

Chỉ có hai API GET. `/api/v2/handwriting/attempts` trả 404. Hàm `evaluateHandwriting` cũ vẫn giữ trong module và từ chối với 405 `METHOD_NOT_ALLOWED`.

Chạy `node --test tests/handwriting.test.js` để kiểm tra dữ liệu, import, rollback, phân trang, alias, ngôn ngữ, xác thực và OpenAPI trong PGlite. Đổi schema thì sinh lại Swagger bằng `npm run api:docs`.
