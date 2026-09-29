# Thiết kế database — HSK 3.0 và IELTS Academic

Ngày thiết kế: 23/09/2026. Cơ sở nghiệp vụ: [báo cáo phân tích hệ thống](../../Learning_Language_App/docs/bao-cao-phan-tich-thiet-ke-he-thong.html), đặc biệt chương 3, 6, 7, 9 và 10. Cơ sở triển khai: backend Express + `pg` hiện tại và các module trong [modules.md](modules.md).

**Đầu ra hiện tại (29/09/2026):** 53 bảng nghiệp vụ PostgreSQL, 1 view tiến độ, 7 migration, seed cấu hình, sơ đồ ERD, từ điển đầy đủ từng cột và bộ kiểm thử database. Schema đã áp dụng lên Supabase ngày 23/09/2026 và xác nhận 51 bảng, 6 lịch sử migration, ngôn ngữ en/zh, 0 khóa học. Ngày 29/09/2026 đã áp dụng thêm 007 và kiểm chứng 53 bảng, 7 migration, community=false cho en/zh. Xem [phiên luyện mobile và kiểm chứng](mobile-practice.md). Các API nghiệp vụ trong backend vẫn chưa được viết.

## 1. Các quyết định chính

| Nội dung | Quyết định và lý do |
|---|---|
| Hệ quản trị | PostgreSQL trên Supabase, theo backend hiện có. SQL sử dụng tính năng phổ biến của PostgreSQL 15+, không yêu cầu extension. Kiểm thử tự động bằng PGlite; staging cần chạy đúng phiên bản PostgreSQL của dự án. |
| Vùng dữ liệu | Schema riêng `learning`, bảng giữ tiền tố `learning_` theo báo cáo. Ví dụ tên đầy đủ `learning.learning_courses`. Repository luôn dùng tên có schema. |
| Truy cập | Android → Express → PostgreSQL. Schema `learning` không nằm trong Supabase Exposed schemas; không cấp quyền cho `anon`/`authenticated`. |
| ID và thời gian | UUID cho thực thể; PK ghép cho bảng nối. `timestamptz` cho thời điểm, `date` cho ngày mục tiêu, `time` + weekday cho giờ rảnh địa phương. Múi giờ IANA ở kế hoạch/cài đặt. |
| Đa ngôn ngữ | Ngôn ngữ học lấy từ curriculum/course. `ui_locale` và `explanation_locale` độc lập. `language_code` lặp ở một số bảng để tạo FK ghép, ngăn liên kết sai ngôn ngữ. |
| Học liệu | Course → Unit (mô-đun) → Lesson revision → Exercise. Bài đã công bố và các câu hỏi/đáp án trực thuộc bị đóng băng; sửa bằng ID/revision mới. |
| Trình độ | `level_label` cho HSK, `target_band` riêng cho mục tiêu IELTS, `difficulty` cho độ khó nội bộ. Band mục tiêu được phép NULL và không phải kết quả học. |
| Cấu trúc dữ liệu | Quan hệ, chủ sở hữu, trạng thái, điểm dùng cột/FK; JSONB chứa các danh sách nhỏ chỉ đọc qua cha như ví dụ từ, stimulus, giờ rảnh, đáp án phiên game và tùy chọn nhắc. Các JSON này cần validator ở service/importer. |
| Lần làm và tiến độ | Attempt là lịch sử; `learning_lesson_progress` là view đọc từ attempts, practice_sessions/practice_answers và activities, không còn bảng ghi riêng. Không ghi đè lần làm cũ khi luyện lại. |
| SRS | Một thẻ/người/mục từ; khóa và chủ đề là bộ lọc qua bảng nối. Không nhân bản thẻ khi cùng từ xuất hiện ở nhiều khóa. |
| Kiểm tra | Đề revision bất biến; mỗi lần thi có responses, phân công người chấm, lịch sử rubric và kết quả từng phần. Chưa chấm có NULL, không có điểm 0 giả. |
| Nháp và OCR | Room trên Android giữ nội dung tự luyện, file ghi âm tự luyện, OCR và lịch sử tra cứu. PostgreSQL nhận đáp án luyện viết từng câu và hoạt động Speaking đã tự luyện; file nói/viết của kỳ kiểm tra là luồng riêng. |
| Xóa | Học liệu/khóa lưu trữ bằng trạng thái; membership rời nhóm và bài đăng xóa mềm. FK mặc định RESTRICT/NO ACTION. Chỉ xóa review card mới cascade review events theo BR04. |

Không đưa AI Tutor hội thoại mở, cửa hàng hay chấm band chính thức vào schema: báo cáo xác định ngoài phạm vi dù Android hiện có màn chatbot mẫu. Ba bảng handwriting của bản 65 bảng đã bỏ ở bản 51 bảng; module backend còn là scaffold chưa mở tính năng. Luyện viết thường ngày en/zh dùng ordering hoặc multiple_choice với skill=writing; bài viết tự luận chỉ giữ ở luồng kiểm tra riêng. Cộng đồng hoãn sau bản đầu; các bảng giữ lại nhưng feature tắt.

## 2. Điều chỉnh so với báo cáo gốc

1. Báo cáo giả định có `users` và server v1. Workspace backend thực tế chưa có schema tài khoản/v1. Thiết kế dùng `learning_users` làm hồ sơ học tập và `learning_user_identities(provider, subject, user_id)` để liên kết tài khoản đã được xác thực; không tạo hay thay đổi bảng v1 giả định.
2. Mật khẩu, email xác minh, OTP, refresh token và thu hồi phiên thuộc **identity provider**. Với Supabase Auth, `provider='supabase'`, `subject` là `auth.users.id` đã xác minh qua token; với server cũ dùng provider riêng và ID gốc dạng text. Chỉ provision hồ sơ sau xác minh thành công, trong transaction. Middleware phải ánh xạ subject → application user ID trước khi chạy repository. Không tự nối hai tài khoản chỉ vì cùng email. Lựa chọn nhà cung cấp và adapter FR01 còn phải triển khai; migration này không tạo một hệ thống đăng nhập hoàn chỉnh.
3. Giữ `framework_code + edition` trong phạm vi ngôn ngữ để hai gói bổ trợ zh/en cùng edition không xung đột. `stable_key + revision` của lesson được giới hạn theo course.
4. `grading` được tách khỏi exercises thành `learning_exercise_keys`. Đề thi dùng lesson có `purpose='assessment_bank'`; không trả các bài này trong API bài học thông thường. Tách bảng giúp giới hạn DTO; không thay thế kiểm tra quyền.
5. Bổ sung bảng import/review, rubric version, kết quả từng phần, request chống trùng và audit để hiện thực các quy tắc mô tả trong báo cáo nhưng chưa có bảng đầy đủ.
6. `plan_tasks` dùng FK riêng `lesson_id`/`assessment_id`/`pronunciation_task_id` thay `resource_id` chung, với CHECK chỉ cho đúng một loại. Ôn SRS dùng ngữ cảnh khóa. Chỉ index hoạt động và phiên thời lượng giữ liên kết đa loại do service xác minh.
7. Khóa đang hoạt động vẫn là cài đặt Android. Không ép người dùng trên mọi thiết bị phải xem cùng một khóa.

### 2.1. Rút từ 65 còn 51 bảng

Giữ nguyên checksum của migration 001–005. [Migration 006](../migrations/006_simplify_to_51.sql) chuyển dữ liệu rồi bỏ 14 bảng để database đã chạy bản cũ cũng cập nhật được. Database mới chạy lần lượt cả sáu migration và có 51 bảng ở cuối.

| Bảng bỏ | Dữ liệu chuyển đến / thay thế |
|---|---|
| `learning_features`, `learning_language_features`, `learning_course_features` | Danh mục mã tính năng trong [feature-catalog.js](../src/modules/features/feature-catalog.js); trạng thái ngôn ngữ ở `languages.capabilities.features`, ghi đè của khóa ở `courses.feature_flags` |
| `learning_stimuli` | Mảng `lessons.content.stimuli`; `exercises.stimulus_id` được trigger kiểm tra cùng lesson |
| `learning_examples` | Mảng `lexemes.attributes.examples`; meanings giữ bảng riêng để tìm kiếm tiếng Việt |
| `learning_exercise_grammar` | Một `exercises.grammar_point_id` với FK cùng ngôn ngữ |
| `learning_lesson_progress` | View cùng tên đọc từ attempts/activities; không có bản sao số liệu cần đồng bộ |
| `learning_characters`, `learning_lexeme_characters`, `learning_handwriting_practices` | Chưa đưa luyện nét chữ vào bản này. Migration dừng nếu đã có dữ liệu ở ba bảng để không xóa lịch sử |
| `learning_plan_availability` | Mảng `study_plans.availability` |
| `learning_notification_preferences` | `users.notification_preferences` |
| `learning_game_answers` | Mảng `game_sessions.answers`; server phải khóa hàng phiên và kiểm tra câu trả lời đầu tiên |
| `learning_moderation_actions` | Các dòng append-only trong `audit_events`, giữ người xử lý, hành động, lý do và thời điểm |

Migration cũng dừng nếu một exercise cũ gắn nhiều grammar point, content JSON trùng ID, hoặc tiến độ lưu sẵn không thể dựng lại từ lịch sử. Những trường hợp đó cần đối chiếu dữ liệu trước khi quyết định chuyển tiếp. Rubric, điểm từng phần, review event và notification delivery vẫn là bảng riêng để giữ lịch sử/kiểm soát quyền.

## 3. ERD theo nhóm nghiệp vụ

Các nhãn dưới đây bỏ tiền tố `learning_` để dễ đọc. Chi tiết PK/FK, nullability, CHECK và index của toàn bộ 53 bảng nằm trong [từ điển dữ liệu](database-dictionary.md), sinh trực tiếp từ migration đã chạy.

### 3.1. Tài khoản, học liệu và từ điển

```mermaid
erDiagram
  users ||--o{ user_identities : maps
  users ||--o{ user_roles : has
  languages ||--o{ curriculum_versions : defines
  curriculum_versions ||--o{ courses : anchors
  courses ||--o{ units : contains
  units ||--o{ lessons : contains
  lessons ||--o{ exercises : contains
  exercises ||--o| exercise_keys : grades
  lessons ||--o{ lesson_lexemes : links
  lexemes ||--o{ lesson_lexemes : used_in
  languages ||--o{ lexemes : owns
  lexemes ||--o{ meanings : explains
  topics ||--o{ topic_lexemes : contains
  lexemes ||--o{ topic_lexemes : belongs
  grammar_points o|--o{ exercises : practices
  content_imports ||--o{ lessons : traces
```

### 3.2. Hoạt động học và SRS

```mermaid
erDiagram
  users ||--o{ enrollments : joins
  courses ||--o{ enrollments : accepts
  enrollments ||--o{ attempts : records
  lessons ||--o{ attempts : versions
  users ||--o{ review_cards : owns
  lexemes ||--o{ review_cards : represents
  review_cards ||--o{ review_events : schedules
  enrollments ||--o{ study_sessions : measures
  enrollments ||--o{ activities : indexes
  pronunciation_tasks ||--o{ pronunciation_attempts : evaluates
  media_objects ||--o{ pronunciation_attempts : supplies
  enrollments ||--o{ game_sessions : plays
```

### 3.3. Kế hoạch và kiểm tra

```mermaid
erDiagram
  enrollments ||--o{ study_plans : plans
  study_plans ||--o{ plan_tasks : schedules
  assessments ||--|{ assessment_sections : contains
  assessment_sections ||--|{ assessment_items : contains
  exercises ||--o{ assessment_items : references
  rubrics o|--o{ assessment_sections : defines
  assessments ||--o{ assessment_assignments : assigns
  plan_tasks o|--o| assessment_assignments : schedules
  assessment_assignments ||--o{ assessment_attempts : permits
  assessment_attempts ||--o{ assessment_responses : saves
  assessment_items ||--o{ assessment_responses : answers
  media_objects o|--o{ assessment_responses : attaches
  assessment_attempts ||--o{ review_assignments : delegates
  assessment_responses ||--o{ rubric_scores : versions
  review_assignments ||--o{ rubric_scores : authorizes
  assessment_attempts ||--o{ assessment_section_results : aggregates
  assessment_attempts ||--o{ assessment_review_requests : appeals
```

### 3.4. Cộng đồng và thông báo

```mermaid
erDiagram
  community_groups ||--o{ community_memberships : contains
  users ||--o{ community_memberships : joins
  community_groups ||--o{ community_posts : contains
  community_posts ||--o{ community_comments : discusses
  community_posts o|--o{ community_reports : reports
  community_comments o|--o{ community_reports : reports
  community_reports ||--o{ audit_events : moderated_by
  users ||--o{ device_tokens : registers
  plan_tasks ||--o{ notification_events : schedules
  notification_events ||--o{ notification_deliveries : sends
  device_tokens ||--o{ notification_deliveries : receives
```

Một report tham chiếu **đúng một** post hoặc comment. Đường optional trong ERD không thay thế CHECK này. Quan hệ 1–N bắt buộc ở đề đã published; bản draft được phép chưa có đủ section/item. Stimulus, ví dụ, lịch rảnh, tùy chọn nhắc và đáp án game là JSON trong thực thể cha nên không hiện thành bảng ở ERD.

## 4. Nhóm bảng và truy vết yêu cầu

Trong cột bảng, mọi tên đều có tiền tố `learning_` trong SQL.

| Nhóm | Bảng | Yêu cầu |
|---|---|---|
| Hồ sơ và phân quyền | users, user_identities, user_roles | FR01; adapter xác thực/OTP/session ở provider |
| Khả năng sản phẩm | languages, courses.feature_flags; mã hợp lệ trong code | FR02, kiểm tra feature theo khóa/ngôn ngữ |
| Chương trình và biên soạn | curriculum_versions, content_imports, courses, units, lessons, lesson_prerequisites | FR02–03, FR12 |
| Nội dung và đáp án | lessons.content.stimuli, exercises, exercise_keys | FR03–04; FR08–09 dùng prompt/guidance |
| Từ điển | lexemes, meanings, lexemes.attributes.examples, lesson_lexemes | FR05–07; OCR/history cục bộ |
| Chủ đề và ngữ pháp | topics, topic_lexemes, grammar_points, exercises.grammar_point_id | FR13–14 |
| Tiến độ và chống trùng | enrollments, requests, attempts, practice_sessions, practice_answers, activities, study_sessions; view lesson_progress | FR04, FR08–10; T05, T25 |
| SRS | review_cards, review_events | FR06; T07–08, T17–18 |
| Phát âm và file | pronunciation_tasks, pronunciation_attempts, media_objects | FR15; T21, T29 |
| Kế hoạch | study_plans, study_plans.availability, plan_tasks | FR20; T27 |
| Ngân hàng đề | rubrics, assessments, assessment_sections, assessment_items | FR16, FR18 |
| Giao/làm/chấm bài | assessment_assignments, assessment_attempts, assessment_responses, review_assignments, rubric_scores, assessment_section_results, assessment_review_requests | FR16, FR18; T22, T24 |
| Trò chơi | game_sessions, game_sessions.answers | FR17; T23 |
| Thảo luận | community_groups, community_memberships, community_posts, community_comments, community_reports, audit_events | FR19/T26 hoãn, feature tắt |
| Nhắc học | users.notification_preferences, device_tokens, notification_events, notification_deliveries | FR11; T13, T28 |
| Nhật ký quản trị | audit_events | Import, phân công người chấm, thay đổi quyền/chấm/kiểm duyệt |

## 5. Ranh giới database và service

Database không biết danh tính HTTP chỉ từ kết nối `pg`. FK đúng chủ sở hữu **không tự ngăn** backend dùng nhầm `user_id`. Mọi API riêng tư phải lấy application user ID từ token đã xác minh và thêm điều kiện chủ sở hữu ở SQL.

| Quy tắc | Đã thực thi trong SQL | Bắt buộc tại service/importer |
|---|---|---|
| Đúng ngôn ngữ/khóa | FK ghép cho curriculum/course/unit/lesson/exercise; từ–bài, từ–chủ đề, exercise–grammar point | Ngữ nghĩa HSK/IELTS, nguồn/giấy phép, feature enabled trong JSON, framework phù hợp language; không sửa định danh khóa/chương trình sau phát hành |
| Bất biến học liệu | Trigger khóa revision lesson/assessment và child; rubric append-only | Import approved là bất biến; khóa/ngân hàng, các từ/ngữ pháp/phát âm đã duyệt cần quyền nội dung và quy trình version. Không sửa shared lexeme làm thay đổi đáp án: key/snapshot chứa dữ liệu chấm cố định |
| Tiên quyết | FK cùng khóa, không tự phụ thuộc | Recursive validation phát hiện chu trình; khóa course khi sửa đồ thị để tránh hai import đồng thời tạo chu trình |
| Trùng request | UNIQUE trên request/attempt/event, một SRS event/card/version | So sánh hash; trả kết quả cũ hoặc 409; khóa hàng và rollback tất cả khi lỗi |
| Lần làm bài | Enrollment/revision; batch phải đủ exercise ID duy nhất; phiên mobile chỉ hoàn thành khi đủ đáp án đầu; retry append-only | Bài published/phục vụ được, đủ câu, đáp án hợp lệ, tổng số câu chuẩn, chấm đáp án ở server; grammar attempt không tự hoàn thành lesson |
| Media | FK owner + purpose, size ≤10 MiB, duration ≤5 phút, phát âm hết hạn ≤24h; response kiểm tra ready khi gắn file | HEAD/sniff object để xác minh file, consent, URL ký có hạn, quyền reviewer, kiểm tra ready/expiry khi tạo pronunciation attempt |
| Đề cuối mô-đun | Published phải có đúng 4 kỹ năng, mỗi section có item, đúng skill, nguồn từ lesson assessment_bank đã published; tổng thời lượng khớp | Đề periodic khớp nội dung đã học, blueprint/version, rubric descriptors 0–5 đầy đủ, mặc định 10 câu/20 phút; final 5 nghe+5 đọc+1 viết+1 nói/40 phút |
| Tự lưu/nộp | Response đúng attempt/item/user; không sửa nội dung sau submit/hết giờ | Khóa attempt; kiểm tra version, thời điểm server, thời lượng/hạn assignment, retry; lưu identity/assignment của attempt bất biến; không nhận auto-save muộn |
| Chấm bài | Reviewer assignment phải đúng section/rubric; criteria 4 số 0–5 và tổng khớp; score append-only | Quyền reviewer còn hiệu lực, assignment chưa bị thu hồi, rubric đúng tiêu chí, không tự chấm bài mình; objective_points ≤ item.points; optimistic version và idempotency |
| Kết quả | Deferred trigger: chỉ graded khi đủ sections; final là trung bình 4 phần; pass đúng policy; pending không có tổng; retention 90 ngày sau chấm cuối | Section score tính từ đáp án/rubric mới nhất, không nhận score client. Sửa điểm và tổng trong cùng transaction. Periodic dùng trọng số điểm tối đa mỗi section |
| Khung rảnh | Một plan active/user/course, task đúng resource, availability là JSON array | Validator kiểm tra weekday 1–7, start < end, timezone IANA, khung không chồng, DST, task nằm trọn khung, không vượt phút/đè lịch. Khóa plan khi xếp/dời, version conflict trả 409 |
| Thời lượng | Một study session active/user; active_seconds không âm/không vượt thời gian session | Heartbeat 30s, không tính thêm sau 120s vắng heartbeat, đóng khi nền; khóa user/session khi mở phiên mới |
| Game | Mode hợp lệ, `answers` là JSON array trong session, điểm 0–100 | Khóa hàng session và kiểm tra question_id chưa tồn tại; selected_id thuộc snapshot; server time; chỉ nhận đáp án đầu trước hạn; matching 5 cặp ×20, quiz 10 câu ×10, không cộng vào độ chính xác học |
| Cộng đồng | FK membership, post/comment cùng nhóm; report đúng một target; giới hạn chữ; audit append-only | Membership active, nhóm active, quyền tác giả/moderator, optimistic version, rate limit; nội dung plain text, escape khi hiển thị |
| Thông báo | Event key và delivery duy nhất; event/device cùng user; retry ≤3; một account active/installation | Kiểm tra trạng thái plan/task, scheduleVersion, giờ yên lặng, ≤3 sự kiện/ngày/user, claim có hạn, retry, token revocation và xác nhận thiết bị |

Các trạng thái trong CHECK là tập giá trị hợp lệ; trừ những trigger nêu trên, đồ thị chuyển trạng thái được kiểm soát bởi service. Đây không phải hệ thống API/RLS đã hoàn chỉnh.

## 6. Transaction và xử lý đồng thời

### Nộp bài khách quan

1. Mở transaction; lấy/khóa request `(user_id, scope, client_request_id)` bằng insert-on-conflict và SELECT FOR UPDATE. Scope là hằng theo thao tác, ví dụ `lesson.submit`, không lấy tự do từ client.
2. Hash SHA-256 của payload đã validate/canonicalize, gồm resource ID, revision, đáp án. Hash khác → 409; đã có response → trả lại. UNIQUE riêng trong attempts chống ghi trùng lần nữa.
3. Đọc revision/keys tại server, kiểm tra đủ câu. Ghi attempt và activity với `source_id=attempt.id` trong cùng transaction. View lesson_progress tự phản ánh attempt mới.
4. Ghi response vào request và commit. Không tạo hàng request “đang xử lý” ở transaction riêng rồi bỏ dở. Response replay chỉ chứa metadata/kết quả được phép trả; không sao chép bài viết, token hay file vào bảng này.

### Nộp từng câu trên mobile

Idempotency được xử lý trước kiểm tra version: retry đã thành công vẫn trả kết quả cũ dù card.version đã tăng. `SELECT ... FOR UPDATE` card theo cả id/user; so sánh version. Tính ease/interval theo mục 7.7 báo cáo, ghi review_event với version trước cập nhật, rồi tăng card.version. Unique `(card_id, card_version)` chặn một version bị ghi hai lần. Due time dùng server time, mỗi ngày bằng 24 giờ; đây không phải lịch theo nửa đêm địa phương.

Thêm cả chủ đề: `INSERT ... SELECT ... ON CONFLICT (user_id, lexeme_id) DO NOTHING`, giữ lịch của thẻ cũ. Review toàn ngôn ngữ cho phép event.course_id NULL. Chỉ gán course_id nếu lexeme thật sự thuộc khóa; service phải kiểm tra liên kết này. Ôn cùng một thẻ có thể phục vụ nhiều khóa nhưng event chỉ ghi một ngữ cảnh học để tránh đếm đôi thời lượng.

### Kiểm tra và chấm

Khóa assignment khi cấp attempt_no và mở phiên, chỉ cho một lần đang làm/chờ chấm. `expires_at=min(started_at+duration, assignment.due_at)`; không cho mở sau due_at hoặc trước opens_at. Khóa attempt khi save/submit và khi chấm. Autosave dùng `UPDATE ... WHERE version=$expected`, zero rows → 409. Khi hết giờ, worker chốt các câu đã lưu; câu khách quan chưa trả lời tính sai, nói/viết không có bài được ghi nhận rõ trước chấm; không coi lỗi upload/dịch vụ là bài đã chấm 0.

Submit ghi request receipt, đóng response, chấm phần khách quan và tạo phân công phần tự luận. Người chấm tạo một dòng rubric_scores mới; khi sửa điểm cần change_reason, version mới và audit. Cập nhật section_results rồi summary trước commit; deferred trigger kiểm tra cuối transaction. Không dùng điểm game, tự luyện, hay pronunciation làm điểm kiểm tra. Kết quả rubric là 0–100 nội bộ, không quy đổi band/chứng chỉ.

Định kỳ so sánh theo `(course_id, blueprint_key, blueprint_version)`, không gộp đề chỉ vì cùng tên. Yêu cầu xem lại trong 7 ngày sau final_graded_at; hạn phản hồi người chấm 72 giờ là mục tiêu vận hành. Retake cấp attempt mới sau khi lần trước kết thúc, không sửa lịch sử.

### Scheduler và worker

Sinh assignment bằng occurrence_key xác định từ loại/kỳ/plan, có UNIQUE theo user/course. Dời lịch cập nhật cùng assignment, không tạo một kỳ trùng. Với cuối mô-đun, dùng khóa kỳ theo unit, không theo title.

Outbox được tạo cùng transaction xác nhận lịch. Worker claim bằng `FOR UPDATE SKIP LOCKED`, đặt claim_until, commit rồi mới gọi dịch vụ ngoài; timeout cho phép reclaim và dùng idempotency phía provider nếu có. Tối đa 3 retry ngoài lượt đầu. Notification event và từng delivery có vòng đời riêng. Gateway accepted không phải displayed/opened.

Đổi lịch tăng schedule_version, hủy event cũ và tạo event mới. Đổi thiết bị/tài khoản phải disable token cũ trước khi tạo token active mới; nếu token trùng, chuyển quyền bằng luồng revoke/đăng ký đã xác minh, không cập nhật user_id của device đã có delivery lịch sử. Tài khoản app đã logout chặn hiển thị tại máy kể cả logout offline. Push/cục bộ cùng sử dụng event_key và Room DisplayedNotification để chống hiện hai lần.

## 7. Truy vấn và chỉ mục

Các ví dụ dùng tham số của `pg`, user ID luôn đến từ auth adapter.

Thẻ đến hạn trong khóa: dùng EXISTS để một từ nằm ở nhiều bài không tạo nhiều dòng.

```sql
SELECT c.id, c.lexeme_id, c.version, c.due_at
FROM learning.learning_review_cards c
WHERE c.user_id = $1 AND c.language_code = $2 AND c.due_at <= now()
  AND EXISTS (
    SELECT 1 FROM learning.learning_lesson_lexemes ll
    JOIN learning.learning_lessons l ON l.id = ll.lesson_id
    WHERE ll.lexeme_id = c.lexeme_id AND l.course_id = $3
      AND l.purpose <> 'assessment_bank' AND l.status = 'published'
  )
ORDER BY c.due_at, c.id LIMIT $4;
```

Từ ngoài khóa vẫn nằm trong ôn toàn ngôn ngữ bằng cách bỏ EXISTS. Index due theo `(user_id, language_code, due_at, id)` và reverse lookup lexeme→lesson đã có.

Tra từ: chuẩn hóa Unicode NFC, case theo ngôn ngữ và chính sách pinyin tại service; không loại dấu tiếng Việt trong dữ liệu gốc. B-tree hỗ trợ equality/prefix trên `(language_code, normalized_text)` và normalized_pronunciation. Tìm nghĩa dùng `to_tsvector('simple', gloss) @@ plainto_tsquery('simple', $query)` với GIN. Đây là token search cho nghĩa Việt, không phải bộ tách từ Trung; tra Trung bằng normalized_text. Substring/fuzzy không được tuyên bố đã tối ưu, bổ sung pg_trgm sau khi có số đo.

Phiên mobile lấy độ chính xác từ đáp án đầu trong practice_answers, nối phiên/khóa/ngôn ngữ và lọc skill của exercise; không đếm retry hoặc cộng đôi vào attempts. Biểu đồ thời lượng lấy từ study_sessions, độ chính xác lấy từ attempts (`sum(correct_items)/sum(total_items)`), từ đã ôn là `count(distinct card.lexeme_id)` qua review_events, điểm kỹ năng lấy từ section_results của attempt graded. Lọc khoảng thời gian `[from,to)` và user/course trước khi group. Session qua nửa đêm cần chia active time theo ngày tại aggregator, không dồn toàn bộ vào ngày bắt đầu. Múi giờ dùng `AT TIME ZONE $timezone`; ngày không có điểm để NULL. Khi xóa thẻ, event bị xóa theo báo cáo, nên thống kê từ đã ôn của thẻ đó cũng mất; nếu muốn giữ lịch sử cần thay chính sách bằng migration riêng.

Index lịch sử attempt, bài đăng/phân trang, assignment due, task calendar, worker queue và media cleanup có trong DDL. Chỉ tạo thêm index sau EXPLAIN ANALYZE trên dữ liệu đại diện; không dùng GIN cho mọi JSONB. Lưu ý các FK phụ chưa có index riêng nếu chưa có truy vấn tương ứng; cân nhắc khi thao tác xóa/lưu trữ tăng tải.

## 8. Quyền và vòng đời dữ liệu

SQL thu hồi quyền schema/table/function khỏi PUBLIC và Supabase `anon`/`authenticated` nếu các role tồn tại. Không tự tạo role hay đổi Supabase `auth.users`. Vì API chỉ truy cập qua Express, bản này dùng quyền SQL/schema và owner checks ở service, **chưa có chính sách RLS cho direct client**. Nếu muốn mở Supabase Data API sau này phải thiết kế grants/RLS riêng trước.

Migration dùng owner role trong môi trường phát triển. Production nên tách owner/migrator và runtime role; runtime có USAGE schema, SELECT/INSERT/UPDATE theo chức năng, DELETE chỉ cho dữ liệu được phép (ví dụ review_cards), không DDL, TRUNCATE hoặc quyền tắt trigger. Không cấp quyền sửa audit, rubric version hoặc bảng lịch sử migration. Worker chấm, cleanup và nội dung nên dùng role/phạm vi API riêng. Cấu hình quyền triển khai chưa được áp dụng tự động vì repository chưa có tên role/runtime đã chọn.

| Dữ liệu | Chính sách |
|---|---|
| Password/OTP/refresh token | Do provider quản lý; không có plaintext hoặc token trong bảng learning |
| Nội dung học đã publish | Giữ revision để giải thích lịch sử; archive thay vì xóa |
| Audio phát âm | Media expires_at ≤24h; worker xóa ngay sau xử lý nếu được, retry không kéo dài quá 24h; giữ feedback/metrics hợp lệ |
| Audio kiểm tra đang upload/chưa nộp | Đặt expires_at ngắn theo thời hạn attempt và cửa sổ retry; dọn object mồ côi |
| Bài kiểm tra đã nộp/chờ chấm | Gia hạn file trong khi còn cần chấm; worker giám sát bài chờ quá 72h. Chính sách riêng cho bài bỏ dở, không dùng mặc định 90 ngày sau ngày upload |
| Sau chấm cuối | Attempt.purge_after = final_graded_at +90 ngày. Đồng bộ expires_at của media; sửa điểm hợp lệ tính lại thời hạn |
| Khi purge | Xóa object trước và retry nếu lỗi; null response.answer/media_id, đặt purged_at; xóa feedback/change_reason nhạy cảm theo ngoại lệ trigger; redaction lý do review_request. Chỉ giữ IDs tối thiểu, rubric điểm số, kết quả tổng hợp và audit không chứa nội dung |
| Nháp/file tự luyện/OCR | Chỉ trên máy; logout/xóa tài khoản cục bộ dọn toàn bộ theo account |
| Device token/request receipt | Revoke khi logout/đổi tài khoản; đặt retention vận hành. Giữ receipt còn cần retry; không purge receipt trước đối tượng dùng để trả lại kết quả |

Database chỉ lưu thời hạn và ràng buộc, **worker xóa file/nội dung chưa được triển khai**. Retention phải xử lý cả object storage, bảng liên quan, log và chính sách backup; không chỉ xóa media row. Không ghi bài viết, âm thanh, token hoặc presigned URL vào audit/log.

## 9. Android Room

Thiết kế SQLite tương ứng ở [android-local-schema.sql](../../Learning_Language_App/docs/database/android-local-schema.sql); đây là đầu vào để viết Room Entity/DAO/migration, chưa được nối vào app.

AccountScope là gốc partition. CachedContent khóa theo account/course/resource/revision; WritingDraft/SpeakingRecording/LessonDraft theo đúng revision; LookupHistory/OcrHistory theo account và language; PlanCache, AssessmentDraft và DisplayedNotification phục vụ lịch/thi/nhắc. PendingDeviceRevocation chỉ lưu ID hủy đăng ký, không lưu token đăng nhập; cần giữ sau dọn dữ liệu account để thử hủy khi phiên phù hợp còn xác thực được. Nếu credential đã mất thì không thể gọi endpoint auth thông thường để revoke: backend phải dựa thêm vào hạn device registration/rebind ở lần đăng nhập sau, client vẫn chặn push ngay.

DataStore giữ activeCourseId, locale và cache cấu hình nhắc có version; Keystore/private storage giữ refresh token mã hóa. File ghi âm nằm private storage, Room chỉ giữ đường dẫn tương đối và metadata. Xóa row không tự xóa file: repository thực hiện file cleanup có retry; logout phải hủy WorkManager và dọn cả row/file. Không có outbox nộp điểm/SRS offline; mạng là điều kiện của luồng nộp bài.

## 10. Migration, seed và chạy kiểm thử

| File | Nội dung |
|---|---|
| [001_identity_catalog.sql](../migrations/001_identity_catalog.sql) | Identity mapping, feature, curriculum, học liệu, từ điển/chủ đề/ngữ pháp |
| [002_learning_records.sql](../migrations/002_learning_records.sql) | Enrollment, attempt, SRS, pronunciation/media, handwriting |
| [003_assessments_planner.sql](../migrations/003_assessments_planner.sql) | Plan, ngân hàng đề, làm/chấm thi, game, session/activity |
| [004_community_notifications.sql](../migrations/004_community_notifications.sql) | Community, moderation, notification outbox/delivery, audit |
| [005_integrity.sql](../migrations/005_integrity.sql) | Publication freeze, validation, retention guard, deferred grade checks, thu hồi quyền |
| [006_simplify_to_51.sql](../migrations/006_simplify_to_51.sql) | Chuyển dữ liệu từ 14 bảng phụ, giữ 51 bảng và view tiến độ |
| [007_mobile_practice.sql](../migrations/007_mobile_practice.sql) | Hai bảng phiên/đáp án, guard hoàn thành, view tiến độ và tắt cộng đồng |(../seeds/001_reference_data.sql) | zh/en và 13 tính năng trong languages.capabilities |

Không seed tài khoản admin hay mật khẩu mặc định. Không bịa source_hash của giáo trình, ngày thẩm định hoặc tự publish 22 bài chưa biên soạn. Dữ liệu fixture trong test có nhãn test và chỉ sống trong bộ nhớ.

Chạy từ thư mục backend:

```powershell
npm ci
npm run db:migrations   # liệt kê file và checksum; không kết nối DB
npm run test:db         # PostgreSQL trong bộ nhớ, không dùng DATABASE_URL
npm run db:docs         # sinh lại từ điển từ catalog của DB kiểm thử
npm run check
npm test
```

Khi đã chọn database staging đích, cấu hình DATABASE_URL **hoặc** đủ năm DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD cùng TLS như README, sao lưu và kiểm tra restore nếu có dữ liệu cũ; sau đó chạy thủ công:

```powershell
npm run db:check
npm run db:migrate -- --apply
npm run db:seed -- --apply
```

`--apply` là cờ thực thi cố ý, không tự chạy ở API startup. Runner đọc SQL theo số, dùng một transaction/connection và advisory lock, lưu SHA-256 vào `learning.schema_migrations`; migration đã chạy bị đổi/xóa hoặc chèn ngược thứ tự sẽ bị từ chối. Lỗi làm rollback toàn bộ nhóm migration đang chờ. File SQL dùng SET LOCAL nên nếu chạy bằng công cụ khác phải bọc transaction; nên dùng runner để có lịch sử/checksum. Dùng direct connection hoặc session pooler theo backend README.

Rollback phát hành: tắt route v2/khôi phục phiên bản API; giữ dữ liệu và bổ sung migration sửa tiếp. Không cung cấp down migration DROP TABLE làm mất tiến độ. Migration không đụng bảng v1. Muốn giữ tài khoản cũ cần kiểm kê schema/ID/provider thực tế rồi import mapping đã xác minh; enrollment mới bắt đầu rỗng.

## 11. Kết quả kiểm chứng và việc còn lại

SQL đã chạy thành công trong PostgreSQL WASM/PGlite với seed chạy hai lần. Test bao phủ migration checksum/rollback, FK chéo ngôn ngữ/khóa/chủ sở hữu, duplicate request/card/version, đóng băng revision, publication bốn kỹ năng, response sau submit, rubric, tổng điểm đủ bốn phần, active plan/session, notification owner, report target và quyền schema. Xem [database.test.js](../tests/database.test.js).

Kết quả chạy được ghi ở [biên bản kiểm chứng](database-verification.md), gồm cả nâng cấp từ schema 65 bảng có dữ liệu sang 51 bảng và kiểm tra SQLite trong bộ nhớ.

PGlite có một kết nối: chưa chứng minh race giữa hai session PostgreSQL thật, hiệu năng, Supabase grants cấu hình thực tế hay chất lượng học liệu. Trước dùng thật cần: chọn auth adapter; viết service theo bảng quy tắc; chạy integration trên staging hai kết nối (T05/T08/T27/T28); importer/dry-run và bộ học liệu được review; worker/retention/storage; Room DAO; kiểm thử permission/reviewer/media và restore backup. Không coi các test schema là nghiệm thu FR01–FR20 hoàn chỉnh.

## 12. Tài liệu kỹ thuật tham chiếu

- [PostgreSQL — Constraints](https://www.postgresql.org/docs/current/ddl-constraints.html): dùng FK/UNIQUE cho liên kết; CHECK không thay thế kiểm tra dữ liệu liên bảng.
- [PostgreSQL — SELECT, row locking](https://www.postgresql.org/docs/current/sql-select.html): row lock và SKIP LOCKED cho transaction/queue.
- [Supabase — Securing your API](https://supabase.com/docs/guides/api/securing-your-api): ranh giới exposed schemas và quyền truy cập.
- [PGlite — Getting started](https://pglite.dev/docs/): môi trường PostgreSQL tạm để kiểm thử SQL.
