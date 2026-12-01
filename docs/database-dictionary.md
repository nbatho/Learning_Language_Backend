# Từ điển dữ liệu vật lý

Sinh từ PostgreSQL catalog sau khi chạy toàn bộ migration trong PGlite; không đọc database thật.

Xem [thiết kế và quy tắc nghiệp vụ](database-design.md). `NO` ở cột NULL nghĩa là bắt buộc.

Có **57 bảng nghiệp vụ** và bảng lịch sử migration. Kiểu thời gian có timezone lưu thời điểm tuyệt đối; chuyển múi giờ khi hiển thị.

## learning_activities

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| lesson_id | uuid | YES | — |
| exercise_id | uuid | YES | — |
| kind | text | NO | — |
| source_id | uuid | NO | — |
| client_request_id | uuid | NO | — |
| metadata | jsonb | NO | '{}'::jsonb |
| occurred_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_activities_check`: `CHECK (((exercise_id IS NULL) OR (lesson_id IS NOT NULL)))`
- `learning_activities_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_activities_course_id_not_null`: `NOT NULL course_id`
- `learning_activities_exercise_id_lesson_id_fkey`: `FOREIGN KEY (exercise_id, lesson_id) REFERENCES learning.learning_exercises(id, lesson_id)`
- `learning_activities_id_not_null`: `NOT NULL id`
- `learning_activities_kind_check`: `CHECK ((kind = ANY (ARRAY['objective'::text, 'self_practice'::text, 'review'::text, 'pronunciation'::text, 'game'::text, 'assessment'::text])))`
- `learning_activities_kind_not_null`: `NOT NULL kind`
- `learning_activities_lesson_id_course_id_fkey`: `FOREIGN KEY (lesson_id, course_id) REFERENCES learning.learning_lessons(id, course_id)`
- `learning_activities_metadata_check`: `CHECK ((jsonb_typeof(metadata) = 'object'::text))`
- `learning_activities_metadata_not_null`: `NOT NULL metadata`
- `learning_activities_occurred_at_not_null`: `NOT NULL occurred_at`
- `learning_activities_pkey`: `PRIMARY KEY (id)`
- `learning_activities_source_id_not_null`: `NOT NULL source_id`
- `learning_activities_user_id_client_request_id_key`: `UNIQUE (user_id, client_request_id)`
- `learning_activities_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_activities_user_id_kind_source_id_key`: `UNIQUE (user_id, kind, source_id)`
- `learning_activities_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_activities_pkey ON learning.learning_activities USING btree (id)`
- `CREATE UNIQUE INDEX learning_activities_user_id_client_request_id_key ON learning.learning_activities USING btree (user_id, client_request_id)`
- `CREATE UNIQUE INDEX learning_activities_user_id_kind_source_id_key ON learning.learning_activities USING btree (user_id, kind, source_id)`
- `CREATE INDEX learning_activity_analytics ON learning.learning_activities USING btree (user_id, course_id, occurred_at, kind)`

## learning_assessment_ai_jobs

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| attempt_id | uuid | NO | — |
| section_id | uuid | NO | — |
| status | text | NO | 'pending'::text |
| attempts | integer | NO | 0 |
| locked_until | timestamp with time zone | YES | — |
| last_error | text | YES | — |
| created_at | timestamp with time zone | NO | now() |
| updated_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_assessment_ai_jobs_attempt_id_not_null`: `NOT NULL attempt_id`
- `learning_assessment_ai_jobs_attempt_id_section_id_fkey`: `FOREIGN KEY (attempt_id, section_id) REFERENCES learning.learning_assessment_section_results(attempt_id, section_id)`
- `learning_assessment_ai_jobs_attempts_check`: `CHECK ((attempts >= 0))`
- `learning_assessment_ai_jobs_attempts_not_null`: `NOT NULL attempts`
- `learning_assessment_ai_jobs_created_at_not_null`: `NOT NULL created_at`
- `learning_assessment_ai_jobs_last_error_check`: `CHECK (((last_error IS NULL) OR (length(last_error) <= 500)))`
- `learning_assessment_ai_jobs_pkey`: `PRIMARY KEY (attempt_id, section_id)`
- `learning_assessment_ai_jobs_section_id_not_null`: `NOT NULL section_id`
- `learning_assessment_ai_jobs_status_check`: `CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text])))`
- `learning_assessment_ai_jobs_status_not_null`: `NOT NULL status`
- `learning_assessment_ai_jobs_updated_at_not_null`: `NOT NULL updated_at`

Chỉ mục:

- `CREATE INDEX learning_assessment_ai_jobs_pending ON learning.learning_assessment_ai_jobs USING btree (status, locked_until, created_at) WHERE (status = ANY (ARRAY['pending'::text, 'processing'::text]))`
- `CREATE UNIQUE INDEX learning_assessment_ai_jobs_pkey ON learning.learning_assessment_ai_jobs USING btree (attempt_id, section_id)`

## learning_assessment_assignments

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| assessment_id | uuid | NO | — |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| plan_task_id | uuid | YES | — |
| occurrence_key | text | NO | — |
| opens_at | timestamp with time zone | NO | — |
| due_at | timestamp with time zone | NO | — |
| status | text | NO | 'assigned'::text |

Ràng buộc:

- `learning_assessment_assignmen_id_user_id_assessment_id_cour_key`: `UNIQUE (id, user_id, assessment_id, course_id)`
- `learning_assessment_assignmen_plan_task_id_user_id_course__fkey`: `FOREIGN KEY (plan_task_id, user_id, course_id, assessment_id) REFERENCES learning.learning_plan_tasks(id, user_id, course_id, assessment_id)`
- `learning_assessment_assignmen_user_id_course_id_occurrence__key`: `UNIQUE (user_id, course_id, occurrence_key)`
- `learning_assessment_assignments_assessment_id_course_id_fkey`: `FOREIGN KEY (assessment_id, course_id) REFERENCES learning.learning_assessments(id, course_id)`
- `learning_assessment_assignments_assessment_id_not_null`: `NOT NULL assessment_id`
- `learning_assessment_assignments_check`: `CHECK ((due_at > opens_at))`
- `learning_assessment_assignments_course_id_not_null`: `NOT NULL course_id`
- `learning_assessment_assignments_due_at_not_null`: `NOT NULL due_at`
- `learning_assessment_assignments_id_not_null`: `NOT NULL id`
- `learning_assessment_assignments_occurrence_key_not_null`: `NOT NULL occurrence_key`
- `learning_assessment_assignments_opens_at_not_null`: `NOT NULL opens_at`
- `learning_assessment_assignments_pkey`: `PRIMARY KEY (id)`
- `learning_assessment_assignments_plan_task_id_key`: `UNIQUE (plan_task_id)`
- `learning_assessment_assignments_status_check`: `CHECK ((status = ANY (ARRAY['assigned'::text, 'cancelled'::text, 'completed'::text])))`
- `learning_assessment_assignments_status_not_null`: `NOT NULL status`
- `learning_assessment_assignments_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_assessment_assignments_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_assessment_assignmen_id_user_id_assessment_id_cour_key ON learning.learning_assessment_assignments USING btree (id, user_id, assessment_id, course_id)`
- `CREATE UNIQUE INDEX learning_assessment_assignmen_user_id_course_id_occurrence__key ON learning.learning_assessment_assignments USING btree (user_id, course_id, occurrence_key)`
- `CREATE UNIQUE INDEX learning_assessment_assignments_pkey ON learning.learning_assessment_assignments USING btree (id)`
- `CREATE UNIQUE INDEX learning_assessment_assignments_plan_task_id_key ON learning.learning_assessment_assignments USING btree (plan_task_id)`
- `CREATE INDEX learning_assignment_due ON learning.learning_assessment_assignments USING btree (user_id, status, due_at)`

## learning_assessment_attempts

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| assignment_id | uuid | NO | — |
| user_id | uuid | NO | — |
| assessment_id | uuid | NO | — |
| course_id | uuid | NO | — |
| attempt_no | integer | NO | — |
| client_request_id | uuid | NO | — |
| status | text | NO | 'in_progress'::text |
| started_at | timestamp with time zone | NO | now() |
| expires_at | timestamp with time zone | NO | — |
| submitted_at | timestamp with time zone | YES | — |
| final_graded_at | timestamp with time zone | YES | — |
| total_score | numeric(5,2) | YES | — |
| passed | boolean | YES | — |
| result_version | integer | NO | 1 |
| purge_after | timestamp with time zone | YES | — |
| purged_at | timestamp with time zone | YES | — |

Ràng buộc:

- `learning_assessment_attempts_assessment_id_not_null`: `NOT NULL assessment_id`
- `learning_assessment_attempts_assignment_id_attempt_no_key`: `UNIQUE (assignment_id, attempt_no)`
- `learning_assessment_attempts_assignment_id_not_null`: `NOT NULL assignment_id`
- `learning_assessment_attempts_assignment_id_user_id_assessm_fkey`: `FOREIGN KEY (assignment_id, user_id, assessment_id, course_id) REFERENCES learning.learning_assessment_assignments(id, user_id, assessment_id, course_id)`
- `learning_assessment_attempts_attempt_no_check`: `CHECK ((attempt_no > 0))`
- `learning_assessment_attempts_attempt_no_not_null`: `NOT NULL attempt_no`
- `learning_assessment_attempts_check`: `CHECK ((expires_at > started_at))`
- `learning_assessment_attempts_check1`: `CHECK (((submitted_at IS NULL) OR (submitted_at >= started_at)))`
- `learning_assessment_attempts_check2`: `CHECK ((((status = 'graded'::text) AND (total_score IS NOT NULL) AND (passed IS NOT NULL) AND (final_graded_at IS NOT NULL) AND (purge_after IS NOT NULL)) OR ((status <> 'graded'::text) AND (total_score IS NULL) AND (passed IS NULL))))`
- `learning_assessment_attempts_check3`: `CHECK (((status <> ALL (ARRAY['pending_review'::text, 'graded'::text])) OR (submitted_at IS NOT NULL)))`
- `learning_assessment_attempts_check4`: `CHECK (((purge_after IS NULL) OR ((final_graded_at IS NOT NULL) AND (purge_after = (final_graded_at + '90 days'::interval)))))`
- `learning_assessment_attempts_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_assessment_attempts_course_id_not_null`: `NOT NULL course_id`
- `learning_assessment_attempts_expires_at_not_null`: `NOT NULL expires_at`
- `learning_assessment_attempts_id_assessment_id_key`: `UNIQUE (id, assessment_id)`
- `learning_assessment_attempts_id_not_null`: `NOT NULL id`
- `learning_assessment_attempts_id_user_id_course_id_key`: `UNIQUE (id, user_id, course_id)`
- `learning_assessment_attempts_id_user_id_key`: `UNIQUE (id, user_id)`
- `learning_assessment_attempts_pkey`: `PRIMARY KEY (id)`
- `learning_assessment_attempts_result_version_check`: `CHECK ((result_version > 0))`
- `learning_assessment_attempts_result_version_not_null`: `NOT NULL result_version`
- `learning_assessment_attempts_started_at_not_null`: `NOT NULL started_at`
- `learning_assessment_attempts_status_check`: `CHECK ((status = ANY (ARRAY['in_progress'::text, 'pending_review'::text, 'graded'::text, 'expired'::text, 'cancelled'::text])))`
- `learning_assessment_attempts_status_not_null`: `NOT NULL status`
- `learning_assessment_attempts_total_score_check`: `CHECK (((total_score >= (0)::numeric) AND (total_score <= (100)::numeric)))`
- `learning_assessment_attempts_user_id_client_request_id_key`: `UNIQUE (user_id, client_request_id)`
- `learning_assessment_attempts_user_id_not_null`: `NOT NULL user_id`
- `learning_final_result_check`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_assessment_attempts_assignment_id_attempt_no_key ON learning.learning_assessment_attempts USING btree (assignment_id, attempt_no)`
- `CREATE UNIQUE INDEX learning_assessment_attempts_id_assessment_id_key ON learning.learning_assessment_attempts USING btree (id, assessment_id)`
- `CREATE UNIQUE INDEX learning_assessment_attempts_id_user_id_course_id_key ON learning.learning_assessment_attempts USING btree (id, user_id, course_id)`
- `CREATE UNIQUE INDEX learning_assessment_attempts_id_user_id_key ON learning.learning_assessment_attempts USING btree (id, user_id)`
- `CREATE UNIQUE INDEX learning_assessment_attempts_pkey ON learning.learning_assessment_attempts USING btree (id)`
- `CREATE UNIQUE INDEX learning_assessment_attempts_user_id_client_request_id_key ON learning.learning_assessment_attempts USING btree (user_id, client_request_id)`
- `CREATE INDEX learning_assessment_overdue ON learning.learning_assessment_attempts USING btree (expires_at) WHERE (status = 'in_progress'::text)`
- `CREATE UNIQUE INDEX learning_one_unfinished_assessment ON learning.learning_assessment_attempts USING btree (assignment_id) WHERE (status = ANY (ARRAY['in_progress'::text, 'pending_review'::text]))`

## learning_assessment_items

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| section_id | uuid | NO | — |
| assessment_id | uuid | NO | — |
| course_id | uuid | NO | — |
| exercise_id | uuid | NO | — |
| points | numeric(8,2) | NO | — |
| position | integer | NO | — |

Ràng buộc:

- `learning_assessment_items_assessment_id_exercise_id_key`: `UNIQUE (assessment_id, exercise_id)`
- `learning_assessment_items_assessment_id_not_null`: `NOT NULL assessment_id`
- `learning_assessment_items_course_id_not_null`: `NOT NULL course_id`
- `learning_assessment_items_exercise_id_course_id_fkey`: `FOREIGN KEY (exercise_id, course_id) REFERENCES learning.learning_exercises(id, course_id)`
- `learning_assessment_items_exercise_id_not_null`: `NOT NULL exercise_id`
- `learning_assessment_items_id_assessment_id_key`: `UNIQUE (id, assessment_id)`
- `learning_assessment_items_id_not_null`: `NOT NULL id`
- `learning_assessment_items_id_section_id_assessment_id_key`: `UNIQUE (id, section_id, assessment_id)`
- `learning_assessment_items_pkey`: `PRIMARY KEY (id)`
- `learning_assessment_items_points_check`: `CHECK ((points > (0)::numeric))`
- `learning_assessment_items_points_not_null`: `NOT NULL points`
- `learning_assessment_items_position_check`: `CHECK (("position" > 0))`
- `learning_assessment_items_position_not_null`: `NOT NULL "position"`
- `learning_assessment_items_section_id_assessment_id_course__fkey`: `FOREIGN KEY (section_id, assessment_id, course_id) REFERENCES learning.learning_assessment_sections(id, assessment_id, course_id)`
- `learning_assessment_items_section_id_not_null`: `NOT NULL section_id`
- `learning_assessment_items_section_id_position_key`: `UNIQUE (section_id, "position")`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_assessment_items_assessment_id_exercise_id_key ON learning.learning_assessment_items USING btree (assessment_id, exercise_id)`
- `CREATE UNIQUE INDEX learning_assessment_items_id_assessment_id_key ON learning.learning_assessment_items USING btree (id, assessment_id)`
- `CREATE UNIQUE INDEX learning_assessment_items_id_section_id_assessment_id_key ON learning.learning_assessment_items USING btree (id, section_id, assessment_id)`
- `CREATE UNIQUE INDEX learning_assessment_items_pkey ON learning.learning_assessment_items USING btree (id)`
- `CREATE UNIQUE INDEX learning_assessment_items_section_id_position_key ON learning.learning_assessment_items USING btree (section_id, "position")`

## learning_assessment_responses

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| attempt_id | uuid | NO | — |
| assessment_id | uuid | NO | — |
| user_id | uuid | NO | — |
| item_id | uuid | NO | — |
| answer | jsonb | YES | — |
| media_id | uuid | YES | — |
| media_purpose | text | NO | 'assessment'::text |
| version | integer | NO | 1 |
| objective_points | numeric(8,2) | YES | — |
| updated_at | timestamp with time zone | NO | now() |
| purged_at | timestamp with time zone | YES | — |

Ràng buộc:

- `learning_assessment_responses_assessment_id_not_null`: `NOT NULL assessment_id`
- `learning_assessment_responses_attempt_id_assessment_id_fkey`: `FOREIGN KEY (attempt_id, assessment_id) REFERENCES learning.learning_assessment_attempts(id, assessment_id)`
- `learning_assessment_responses_attempt_id_item_id_key`: `UNIQUE (attempt_id, item_id)`
- `learning_assessment_responses_attempt_id_not_null`: `NOT NULL attempt_id`
- `learning_assessment_responses_attempt_id_user_id_fkey`: `FOREIGN KEY (attempt_id, user_id) REFERENCES learning.learning_assessment_attempts(id, user_id)`
- `learning_assessment_responses_check`: `CHECK (((purged_at IS NULL) OR ((answer IS NULL) AND (media_id IS NULL))))`
- `learning_assessment_responses_id_attempt_id_key`: `UNIQUE (id, attempt_id)`
- `learning_assessment_responses_id_not_null`: `NOT NULL id`
- `learning_assessment_responses_item_id_assessment_id_fkey`: `FOREIGN KEY (item_id, assessment_id) REFERENCES learning.learning_assessment_items(id, assessment_id)`
- `learning_assessment_responses_item_id_not_null`: `NOT NULL item_id`
- `learning_assessment_responses_media_id_user_id_media_purpo_fkey`: `FOREIGN KEY (media_id, user_id, media_purpose) REFERENCES learning.learning_media_objects(id, owner_id, purpose)`
- `learning_assessment_responses_media_purpose_check`: `CHECK ((media_purpose = 'assessment'::text))`
- `learning_assessment_responses_media_purpose_not_null`: `NOT NULL media_purpose`
- `learning_assessment_responses_objective_points_check`: `CHECK ((objective_points >= (0)::numeric))`
- `learning_assessment_responses_pkey`: `PRIMARY KEY (id)`
- `learning_assessment_responses_updated_at_not_null`: `NOT NULL updated_at`
- `learning_assessment_responses_user_id_not_null`: `NOT NULL user_id`
- `learning_assessment_responses_version_check`: `CHECK ((version > 0))`
- `learning_assessment_responses_version_not_null`: `NOT NULL version`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_assessment_responses_attempt_id_item_id_key ON learning.learning_assessment_responses USING btree (attempt_id, item_id)`
- `CREATE UNIQUE INDEX learning_assessment_responses_id_attempt_id_key ON learning.learning_assessment_responses USING btree (id, attempt_id)`
- `CREATE UNIQUE INDEX learning_assessment_responses_pkey ON learning.learning_assessment_responses USING btree (id)`

## learning_assessment_review_requests

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| attempt_id | uuid | NO | — |
| user_id | uuid | NO | — |
| reason | text | YES | — |
| status | text | NO | 'pending'::text |
| client_request_id | uuid | NO | — |
| created_at | timestamp with time zone | NO | now() |
| resolved_at | timestamp with time zone | YES | — |

Ràng buộc:

- `learning_assessment_review_reques_user_id_client_request_id_key`: `UNIQUE (user_id, client_request_id)`
- `learning_assessment_review_requests_attempt_id_not_null`: `NOT NULL attempt_id`
- `learning_assessment_review_requests_attempt_id_user_id_fkey`: `FOREIGN KEY (attempt_id, user_id) REFERENCES learning.learning_assessment_attempts(id, user_id)`
- `learning_assessment_review_requests_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_assessment_review_requests_created_at_not_null`: `NOT NULL created_at`
- `learning_assessment_review_requests_id_not_null`: `NOT NULL id`
- `learning_assessment_review_requests_pkey`: `PRIMARY KEY (id)`
- `learning_assessment_review_requests_status_check`: `CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'rejected'::text, 'resolved'::text])))`
- `learning_assessment_review_requests_status_not_null`: `NOT NULL status`
- `learning_assessment_review_requests_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_assessment_review_reques_user_id_client_request_id_key ON learning.learning_assessment_review_requests USING btree (user_id, client_request_id)`
- `CREATE UNIQUE INDEX learning_assessment_review_requests_pkey ON learning.learning_assessment_review_requests USING btree (id)`
- `CREATE UNIQUE INDEX learning_one_open_appeal ON learning.learning_assessment_review_requests USING btree (attempt_id) WHERE (status = ANY (ARRAY['pending'::text, 'accepted'::text]))`

## learning_assessment_section_results

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| attempt_id | uuid | NO | — |
| assessment_id | uuid | NO | — |
| section_id | uuid | NO | — |
| course_id | uuid | NO | — |
| score | numeric(5,2) | YES | — |
| status | text | NO | 'pending'::text |
| result_version | integer | NO | 1 |

Ràng buộc:

- `learning_assessment_section_r_section_id_assessment_id_cou_fkey`: `FOREIGN KEY (section_id, assessment_id, course_id) REFERENCES learning.learning_assessment_sections(id, assessment_id, course_id)`
- `learning_assessment_section_resul_attempt_id_assessment_id_fkey`: `FOREIGN KEY (attempt_id, assessment_id) REFERENCES learning.learning_assessment_attempts(id, assessment_id)`
- `learning_assessment_section_results_assessment_id_not_null`: `NOT NULL assessment_id`
- `learning_assessment_section_results_attempt_id_not_null`: `NOT NULL attempt_id`
- `learning_assessment_section_results_check`: `CHECK (((status = 'graded'::text) = (score IS NOT NULL)))`
- `learning_assessment_section_results_course_id_not_null`: `NOT NULL course_id`
- `learning_assessment_section_results_pkey`: `PRIMARY KEY (attempt_id, section_id)`
- `learning_assessment_section_results_result_version_check`: `CHECK ((result_version > 0))`
- `learning_assessment_section_results_result_version_not_null`: `NOT NULL result_version`
- `learning_assessment_section_results_score_check`: `CHECK (((score >= (0)::numeric) AND (score <= (100)::numeric)))`
- `learning_assessment_section_results_section_id_not_null`: `NOT NULL section_id`
- `learning_assessment_section_results_status_check`: `CHECK ((status = ANY (ARRAY['pending'::text, 'graded'::text])))`
- `learning_assessment_section_results_status_not_null`: `NOT NULL status`
- `learning_section_result_check`: `TRIGGER DEFERRABLE INITIALLY DEFERRED`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_assessment_section_results_pkey ON learning.learning_assessment_section_results USING btree (attempt_id, section_id)`

## learning_assessment_sections

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| assessment_id | uuid | NO | — |
| course_id | uuid | NO | — |
| skill | text | NO | — |
| rubric_id | uuid | YES | — |
| duration_minutes | integer | NO | — |
| position | integer | NO | — |

Ràng buộc:

- `learning_assessment_sections_assessment_id_course_id_fkey`: `FOREIGN KEY (assessment_id, course_id) REFERENCES learning.learning_assessments(id, course_id)`
- `learning_assessment_sections_assessment_id_not_null`: `NOT NULL assessment_id`
- `learning_assessment_sections_assessment_id_position_key`: `UNIQUE (assessment_id, "position")`
- `learning_assessment_sections_assessment_id_skill_key`: `UNIQUE (assessment_id, skill)`
- `learning_assessment_sections_check`: `CHECK (((skill = ANY (ARRAY['writing'::text, 'speaking'::text])) = (rubric_id IS NOT NULL)))`
- `learning_assessment_sections_course_id_not_null`: `NOT NULL course_id`
- `learning_assessment_sections_duration_minutes_check`: `CHECK ((duration_minutes > 0))`
- `learning_assessment_sections_duration_minutes_not_null`: `NOT NULL duration_minutes`
- `learning_assessment_sections_id_assessment_id_course_id_key`: `UNIQUE (id, assessment_id, course_id)`
- `learning_assessment_sections_id_not_null`: `NOT NULL id`
- `learning_assessment_sections_pkey`: `PRIMARY KEY (id)`
- `learning_assessment_sections_position_check`: `CHECK (("position" > 0))`
- `learning_assessment_sections_position_not_null`: `NOT NULL "position"`
- `learning_assessment_sections_rubric_id_skill_fkey`: `FOREIGN KEY (rubric_id, skill) REFERENCES learning.learning_rubrics(id, skill)`
- `learning_assessment_sections_skill_check`: `CHECK ((skill = ANY (ARRAY['listening'::text, 'reading'::text, 'writing'::text, 'speaking'::text, 'grammar'::text, 'vocabulary'::text])))`
- `learning_assessment_sections_skill_not_null`: `NOT NULL skill`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_assessment_sections_assessment_id_position_key ON learning.learning_assessment_sections USING btree (assessment_id, "position")`
- `CREATE UNIQUE INDEX learning_assessment_sections_assessment_id_skill_key ON learning.learning_assessment_sections USING btree (assessment_id, skill)`
- `CREATE UNIQUE INDEX learning_assessment_sections_id_assessment_id_course_id_key ON learning.learning_assessment_sections USING btree (id, assessment_id, course_id)`
- `CREATE UNIQUE INDEX learning_assessment_sections_pkey ON learning.learning_assessment_sections USING btree (id)`

## learning_assessments

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| course_id | uuid | NO | — |
| unit_id | uuid | YES | — |
| stable_key | text | NO | — |
| revision | integer | NO | — |
| kind | text | NO | — |
| blueprint_key | text | NO | — |
| blueprint_version | integer | NO | — |
| blueprint | jsonb | NO | — |
| title | text | NO | — |
| duration_minutes | integer | NO | — |
| pass_total | numeric(5,2) | NO | 60 |
| pass_each_skill | numeric(5,2) | NO | 40 |
| listening_policy | jsonb | NO | '{"maxPlays": 2, "transcript": "after_submit"}'::jsonb |
| status | text | NO | 'draft'::text |
| published_at | timestamp with time zone | YES | — |
| import_id | uuid | NO | — |

Ràng buộc:

- `learning_assessments_blueprint_check`: `CHECK ((jsonb_typeof(blueprint) = 'object'::text))`
- `learning_assessments_blueprint_key_not_null`: `NOT NULL blueprint_key`
- `learning_assessments_blueprint_not_null`: `NOT NULL blueprint`
- `learning_assessments_blueprint_version_check`: `CHECK ((blueprint_version > 0))`
- `learning_assessments_blueprint_version_not_null`: `NOT NULL blueprint_version`
- `learning_assessments_check`: `CHECK (((kind = 'module_final'::text) = (unit_id IS NOT NULL)))`
- `learning_assessments_check1`: `CHECK (((status <> 'published'::text) OR (published_at IS NOT NULL)))`
- `learning_assessments_course_id_fkey`: `FOREIGN KEY (course_id) REFERENCES learning.learning_courses(id)`
- `learning_assessments_course_id_not_null`: `NOT NULL course_id`
- `learning_assessments_course_id_stable_key_revision_key`: `UNIQUE (course_id, stable_key, revision)`
- `learning_assessments_duration_minutes_check`: `CHECK (((duration_minutes >= 1) AND (duration_minutes <= 180)))`
- `learning_assessments_duration_minutes_not_null`: `NOT NULL duration_minutes`
- `learning_assessments_id_course_id_key`: `UNIQUE (id, course_id)`
- `learning_assessments_id_not_null`: `NOT NULL id`
- `learning_assessments_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_assessments_import_id_not_null`: `NOT NULL import_id`
- `learning_assessments_kind_check`: `CHECK ((kind = ANY (ARRAY['periodic'::text, 'module_final'::text])))`
- `learning_assessments_kind_not_null`: `NOT NULL kind`
- `learning_assessments_listening_policy_not_null`: `NOT NULL listening_policy`
- `learning_assessments_pass_each_skill_check`: `CHECK (((pass_each_skill >= (0)::numeric) AND (pass_each_skill <= (100)::numeric)))`
- `learning_assessments_pass_each_skill_not_null`: `NOT NULL pass_each_skill`
- `learning_assessments_pass_total_check`: `CHECK (((pass_total >= (0)::numeric) AND (pass_total <= (100)::numeric)))`
- `learning_assessments_pass_total_not_null`: `NOT NULL pass_total`
- `learning_assessments_pkey`: `PRIMARY KEY (id)`
- `learning_assessments_revision_check`: `CHECK ((revision > 0))`
- `learning_assessments_revision_not_null`: `NOT NULL revision`
- `learning_assessments_stable_key_not_null`: `NOT NULL stable_key`
- `learning_assessments_status_check`: `CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])))`
- `learning_assessments_status_not_null`: `NOT NULL status`
- `learning_assessments_title_not_null`: `NOT NULL title`
- `learning_assessments_unit_id_course_id_fkey`: `FOREIGN KEY (unit_id, course_id) REFERENCES learning.learning_units(id, course_id)`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_assessments_course_id_stable_key_revision_key ON learning.learning_assessments USING btree (course_id, stable_key, revision)`
- `CREATE UNIQUE INDEX learning_assessments_id_course_id_key ON learning.learning_assessments USING btree (id, course_id)`
- `CREATE UNIQUE INDEX learning_assessments_pkey ON learning.learning_assessments USING btree (id)`

## learning_attempts

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| lesson_id | uuid | NO | — |
| content_version | integer | NO | — |
| kind | text | NO | 'lesson'::text |
| client_request_id | uuid | NO | — |
| payload_hash | text | NO | — |
| answers | jsonb | NO | — |
| result | jsonb | NO | — |
| correct_items | integer | NO | — |
| total_items | integer | NO | — |
| submitted_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_attempts_answers_check`: `CHECK ((jsonb_typeof(answers) = 'array'::text))`
- `learning_attempts_answers_not_null`: `NOT NULL answers`
- `learning_attempts_check`: `CHECK ((correct_items <= total_items))`
- `learning_attempts_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_attempts_content_version_not_null`: `NOT NULL content_version`
- `learning_attempts_correct_items_check`: `CHECK ((correct_items >= 0))`
- `learning_attempts_correct_items_not_null`: `NOT NULL correct_items`
- `learning_attempts_course_id_not_null`: `NOT NULL course_id`
- `learning_attempts_id_not_null`: `NOT NULL id`
- `learning_attempts_id_user_id_course_id_key`: `UNIQUE (id, user_id, course_id)`
- `learning_attempts_kind_check`: `CHECK ((kind = ANY (ARRAY['lesson'::text, 'grammar'::text])))`
- `learning_attempts_kind_not_null`: `NOT NULL kind`
- `learning_attempts_lesson_id_content_version_fkey`: `FOREIGN KEY (lesson_id, content_version) REFERENCES learning.learning_lessons(id, revision)`
- `learning_attempts_lesson_id_course_id_fkey`: `FOREIGN KEY (lesson_id, course_id) REFERENCES learning.learning_lessons(id, course_id)`
- `learning_attempts_lesson_id_not_null`: `NOT NULL lesson_id`
- `learning_attempts_payload_hash_check`: `CHECK ((payload_hash ~ '^[a-f0-9]{64}$'::text))`
- `learning_attempts_payload_hash_not_null`: `NOT NULL payload_hash`
- `learning_attempts_pkey`: `PRIMARY KEY (id)`
- `learning_attempts_result_check`: `CHECK ((jsonb_typeof(result) = 'object'::text))`
- `learning_attempts_result_not_null`: `NOT NULL result`
- `learning_attempts_submitted_at_not_null`: `NOT NULL submitted_at`
- `learning_attempts_total_items_check`: `CHECK ((total_items > 0))`
- `learning_attempts_total_items_not_null`: `NOT NULL total_items`
- `learning_attempts_user_id_client_request_id_key`: `UNIQUE (user_id, client_request_id)`
- `learning_attempts_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_attempts_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE INDEX learning_attempt_history ON learning.learning_attempts USING btree (user_id, lesson_id, submitted_at DESC)`
- `CREATE UNIQUE INDEX learning_attempts_id_user_id_course_id_key ON learning.learning_attempts USING btree (id, user_id, course_id)`
- `CREATE UNIQUE INDEX learning_attempts_pkey ON learning.learning_attempts USING btree (id)`
- `CREATE UNIQUE INDEX learning_attempts_user_id_client_request_id_key ON learning.learning_attempts USING btree (user_id, client_request_id)`

## learning_audit_events

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| actor_id | uuid | YES | — |
| action | text | NO | — |
| entity_type | text | NO | — |
| entity_id | uuid | NO | — |
| metadata | jsonb | NO | '{}'::jsonb |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_audit_events_action_not_null`: `NOT NULL action`
- `learning_audit_events_actor_id_fkey`: `FOREIGN KEY (actor_id) REFERENCES learning.learning_users(id)`
- `learning_audit_events_created_at_not_null`: `NOT NULL created_at`
- `learning_audit_events_entity_id_not_null`: `NOT NULL entity_id`
- `learning_audit_events_entity_type_not_null`: `NOT NULL entity_type`
- `learning_audit_events_id_not_null`: `NOT NULL id`
- `learning_audit_events_metadata_check`: `CHECK ((jsonb_typeof(metadata) = 'object'::text))`
- `learning_audit_events_metadata_not_null`: `NOT NULL metadata`
- `learning_audit_events_pkey`: `PRIMARY KEY (id)`

Chỉ mục:

- `CREATE INDEX learning_audit_entity ON learning.learning_audit_events USING btree (entity_type, entity_id, created_at)`
- `CREATE UNIQUE INDEX learning_audit_events_pkey ON learning.learning_audit_events USING btree (id)`

## learning_auth_challenges

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| user_id | uuid | NO | — |
| kind | text | NO | — |
| secret_hash | text | NO | — |
| expires_at | timestamp with time zone | NO | — |
| attempts | integer | NO | 0 |
| consumed_at | timestamp with time zone | YES | — |

Ràng buộc:

- `learning_auth_challenges_attempts_check`: `CHECK (((attempts >= 0) AND (attempts <= 5)))`
- `learning_auth_challenges_attempts_not_null`: `NOT NULL attempts`
- `learning_auth_challenges_expires_at_not_null`: `NOT NULL expires_at`
- `learning_auth_challenges_kind_check`: `CHECK ((kind = ANY (ARRAY['email_verification'::text, 'password_reset'::text])))`
- `learning_auth_challenges_kind_not_null`: `NOT NULL kind`
- `learning_auth_challenges_pkey`: `PRIMARY KEY (user_id, kind)`
- `learning_auth_challenges_secret_hash_not_null`: `NOT NULL secret_hash`
- `learning_auth_challenges_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_auth_challenges_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_auth_challenges_pkey ON learning.learning_auth_challenges USING btree (user_id, kind)`
- `CREATE UNIQUE INDEX learning_auth_challenges_secret_unique ON learning.learning_auth_challenges USING btree (kind, secret_hash)`

## learning_auth_refresh_history

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| refresh_hash | text | NO | — |
| session_id | uuid | NO | — |
| consumed_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_auth_refresh_history_consumed_at_not_null`: `NOT NULL consumed_at`
- `learning_auth_refresh_history_pkey`: `PRIMARY KEY (refresh_hash)`
- `learning_auth_refresh_history_refresh_hash_not_null`: `NOT NULL refresh_hash`
- `learning_auth_refresh_history_session_id_fkey`: `FOREIGN KEY (session_id) REFERENCES learning.learning_auth_sessions(id) ON DELETE CASCADE`
- `learning_auth_refresh_history_session_id_not_null`: `NOT NULL session_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_auth_refresh_history_pkey ON learning.learning_auth_refresh_history USING btree (refresh_hash)`
- `CREATE INDEX learning_auth_refresh_history_session_idx ON learning.learning_auth_refresh_history USING btree (session_id)`

## learning_auth_sessions

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| refresh_hash | text | NO | — |
| expires_at | timestamp with time zone | NO | — |
| revoked_at | timestamp with time zone | YES | — |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_auth_sessions_created_at_not_null`: `NOT NULL created_at`
- `learning_auth_sessions_expires_at_not_null`: `NOT NULL expires_at`
- `learning_auth_sessions_id_not_null`: `NOT NULL id`
- `learning_auth_sessions_pkey`: `PRIMARY KEY (id)`
- `learning_auth_sessions_refresh_hash_key`: `UNIQUE (refresh_hash)`
- `learning_auth_sessions_refresh_hash_not_null`: `NOT NULL refresh_hash`
- `learning_auth_sessions_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_auth_sessions_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE INDEX learning_auth_sessions_expiry_idx ON learning.learning_auth_sessions USING btree (expires_at)`
- `CREATE UNIQUE INDEX learning_auth_sessions_pkey ON learning.learning_auth_sessions USING btree (id)`
- `CREATE UNIQUE INDEX learning_auth_sessions_refresh_hash_key ON learning.learning_auth_sessions USING btree (refresh_hash)`
- `CREATE INDEX learning_auth_sessions_user_id_idx ON learning.learning_auth_sessions USING btree (user_id)`

## learning_chat_messages

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| session_id | uuid | NO | — |
| user_id | uuid | NO | — |
| sequence_no | integer | NO | — |
| role | text | NO | — |
| content | text | NO | — |
| reply_to_message_id | uuid | YES | — |
| client_request_id | text | YES | — |
| model | text | YES | — |
| prompt_tokens | integer | YES | — |
| completion_tokens | integer | YES | — |
| latency_ms | integer | YES | — |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_chat_messages_check`: `CHECK (((role = 'user'::text) OR (client_request_id IS NULL)))`
- `learning_chat_messages_check1`: `CHECK (((role = 'assistant'::text) OR ((reply_to_message_id IS NULL) AND (model IS NULL) AND (prompt_tokens IS NULL) AND (completion_tokens IS NULL) AND (latency_ms IS NULL))))`
- `learning_chat_messages_client_request_id_check`: `CHECK (((client_request_id IS NULL) OR ((length(btrim(client_request_id)) >= 1) AND (length(btrim(client_request_id)) <= 128))))`
- `learning_chat_messages_completion_tokens_check`: `CHECK (((completion_tokens IS NULL) OR (completion_tokens >= 0)))`
- `learning_chat_messages_content_check`: `CHECK (((length(btrim(content)) >= 1) AND (length(btrim(content)) <= 8000)))`
- `learning_chat_messages_content_not_null`: `NOT NULL content`
- `learning_chat_messages_created_at_not_null`: `NOT NULL created_at`
- `learning_chat_messages_id_not_null`: `NOT NULL id`
- `learning_chat_messages_id_session_id_key`: `UNIQUE (id, session_id)`
- `learning_chat_messages_latency_ms_check`: `CHECK (((latency_ms IS NULL) OR (latency_ms >= 0)))`
- `learning_chat_messages_model_check`: `CHECK (((model IS NULL) OR ((length(btrim(model)) >= 1) AND (length(btrim(model)) <= 120))))`
- `learning_chat_messages_pkey`: `PRIMARY KEY (id)`
- `learning_chat_messages_prompt_tokens_check`: `CHECK (((prompt_tokens IS NULL) OR (prompt_tokens >= 0)))`
- `learning_chat_messages_reply_to_message_id_session_id_fkey`: `FOREIGN KEY (reply_to_message_id, session_id) REFERENCES learning.learning_chat_messages(id, session_id)`
- `learning_chat_messages_role_check`: `CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text])))`
- `learning_chat_messages_role_not_null`: `NOT NULL role`
- `learning_chat_messages_sequence_no_check`: `CHECK ((sequence_no >= 1))`
- `learning_chat_messages_sequence_no_not_null`: `NOT NULL sequence_no`
- `learning_chat_messages_session_id_not_null`: `NOT NULL session_id`
- `learning_chat_messages_session_id_sequence_no_key`: `UNIQUE (session_id, sequence_no)`
- `learning_chat_messages_session_id_user_id_fkey`: `FOREIGN KEY (session_id, user_id) REFERENCES learning.learning_chat_sessions(id, user_id)`
- `learning_chat_messages_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_chat_messages_id_session_id_key ON learning.learning_chat_messages USING btree (id, session_id)`
- `CREATE UNIQUE INDEX learning_chat_messages_pkey ON learning.learning_chat_messages USING btree (id)`
- `CREATE UNIQUE INDEX learning_chat_messages_session_id_sequence_no_key ON learning.learning_chat_messages USING btree (session_id, sequence_no)`
- `CREATE UNIQUE INDEX learning_chat_messages_session_request_uidx ON learning.learning_chat_messages USING btree (session_id, client_request_id) WHERE (client_request_id IS NOT NULL)`
- `CREATE INDEX learning_chat_messages_session_seq ON learning.learning_chat_messages USING btree (session_id, sequence_no DESC)`
- `CREATE INDEX learning_chat_messages_user_daily ON learning.learning_chat_messages USING btree (user_id, created_at DESC) WHERE (role = 'user'::text)`

## learning_chat_sessions

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| course_id | uuid | YES | — |
| title | text | NO | ''::text |
| status | text | NO | 'active'::text |
| message_count | integer | NO | 0 |
| last_message_at | timestamp with time zone | NO | now() |
| created_at | timestamp with time zone | NO | now() |
| updated_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_chat_sessions_course_id_language_code_fkey`: `FOREIGN KEY (course_id, language_code) REFERENCES learning.learning_courses(id, language_code)`
- `learning_chat_sessions_created_at_not_null`: `NOT NULL created_at`
- `learning_chat_sessions_id_not_null`: `NOT NULL id`
- `learning_chat_sessions_id_user_id_key`: `UNIQUE (id, user_id)`
- `learning_chat_sessions_language_code_fkey`: `FOREIGN KEY (language_code) REFERENCES learning.learning_languages(code)`
- `learning_chat_sessions_language_code_not_null`: `NOT NULL language_code`
- `learning_chat_sessions_last_message_at_not_null`: `NOT NULL last_message_at`
- `learning_chat_sessions_message_count_check`: `CHECK ((message_count >= 0))`
- `learning_chat_sessions_message_count_not_null`: `NOT NULL message_count`
- `learning_chat_sessions_pkey`: `PRIMARY KEY (id)`
- `learning_chat_sessions_status_check`: `CHECK ((status = ANY (ARRAY['active'::text, 'archived'::text, 'deleted'::text])))`
- `learning_chat_sessions_status_not_null`: `NOT NULL status`
- `learning_chat_sessions_title_check`: `CHECK ((length(title) <= 120))`
- `learning_chat_sessions_title_not_null`: `NOT NULL title`
- `learning_chat_sessions_updated_at_not_null`: `NOT NULL updated_at`
- `learning_chat_sessions_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_chat_sessions_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_chat_sessions_id_user_id_key ON learning.learning_chat_sessions USING btree (id, user_id)`
- `CREATE UNIQUE INDEX learning_chat_sessions_pkey ON learning.learning_chat_sessions USING btree (id)`
- `CREATE INDEX learning_chat_sessions_user_lang_active ON learning.learning_chat_sessions USING btree (user_id, language_code, last_message_at DESC, id DESC) WHERE (status = 'active'::text)`
- `CREATE INDEX learning_chat_sessions_user_status ON learning.learning_chat_sessions USING btree (user_id, status, last_message_at DESC, id DESC)`

## learning_content_imports

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| manifest_key | text | NO | — |
| manifest_hash | text | NO | — |
| source_references | jsonb | NO | — |
| authored_by | uuid | NO | — |
| reviewed_by | uuid | YES | — |
| reviewed_at | timestamp with time zone | YES | — |
| status | text | NO | 'draft'::text |
| validation_report | jsonb | NO | '{}'::jsonb |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_content_imports_authored_by_fkey`: `FOREIGN KEY (authored_by) REFERENCES learning.learning_users(id)`
- `learning_content_imports_authored_by_not_null`: `NOT NULL authored_by`
- `learning_content_imports_check`: `CHECK (((reviewed_by IS NULL) OR (reviewed_by <> authored_by)))`
- `learning_content_imports_check1`: `CHECK (((status <> 'approved'::text) OR ((reviewed_by IS NOT NULL) AND (reviewed_at IS NOT NULL))))`
- `learning_content_imports_created_at_not_null`: `NOT NULL created_at`
- `learning_content_imports_id_not_null`: `NOT NULL id`
- `learning_content_imports_manifest_hash_check`: `CHECK ((manifest_hash ~ '^[a-f0-9]{64}$'::text))`
- `learning_content_imports_manifest_hash_not_null`: `NOT NULL manifest_hash`
- `learning_content_imports_manifest_key_manifest_hash_key`: `UNIQUE (manifest_key, manifest_hash)`
- `learning_content_imports_manifest_key_not_null`: `NOT NULL manifest_key`
- `learning_content_imports_pkey`: `PRIMARY KEY (id)`
- `learning_content_imports_reviewed_by_fkey`: `FOREIGN KEY (reviewed_by) REFERENCES learning.learning_users(id)`
- `learning_content_imports_source_references_check`: `CHECK ((jsonb_typeof(source_references) = 'array'::text))`
- `learning_content_imports_source_references_not_null`: `NOT NULL source_references`
- `learning_content_imports_status_check`: `CHECK ((status = ANY (ARRAY['draft'::text, 'validated'::text, 'approved'::text, 'rejected'::text])))`
- `learning_content_imports_status_not_null`: `NOT NULL status`
- `learning_content_imports_validation_report_not_null`: `NOT NULL validation_report`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_content_imports_manifest_key_manifest_hash_key ON learning.learning_content_imports USING btree (manifest_key, manifest_hash)`
- `CREATE UNIQUE INDEX learning_content_imports_pkey ON learning.learning_content_imports USING btree (id)`

## learning_courses

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| curriculum_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| slug | text | NO | — |
| title | text | NO | — |
| description | text | NO | ''::text |
| level_label | text | YES | — |
| target_band | numeric(2,1) | YES | — |
| status | text | NO | 'draft'::text |
| import_id | uuid | YES | — |
| created_at | timestamp with time zone | NO | now() |
| feature_flags | jsonb | NO | '{}'::jsonb |

Ràng buộc:

- `learning_courses_check`: `CHECK (((level_label IS NULL) OR (target_band IS NULL)))`
- `learning_courses_created_at_not_null`: `NOT NULL created_at`
- `learning_courses_curriculum_id_language_code_fkey`: `FOREIGN KEY (curriculum_id, language_code) REFERENCES learning.learning_curriculum_versions(id, language_code)`
- `learning_courses_curriculum_id_not_null`: `NOT NULL curriculum_id`
- `learning_courses_description_not_null`: `NOT NULL description`
- `learning_courses_feature_flags_check`: `CHECK ((jsonb_typeof(feature_flags) = 'object'::text))`
- `learning_courses_feature_flags_not_null`: `NOT NULL feature_flags`
- `learning_courses_id_language_code_key`: `UNIQUE (id, language_code)`
- `learning_courses_id_not_null`: `NOT NULL id`
- `learning_courses_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_courses_language_code_not_null`: `NOT NULL language_code`
- `learning_courses_pkey`: `PRIMARY KEY (id)`
- `learning_courses_slug_key`: `UNIQUE (slug)`
- `learning_courses_slug_not_null`: `NOT NULL slug`
- `learning_courses_status_check`: `CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])))`
- `learning_courses_status_not_null`: `NOT NULL status`
- `learning_courses_target_band_check`: `CHECK ((((target_band >= (0)::numeric) AND (target_band <= (9)::numeric)) AND (mod((target_band * (10)::numeric), (5)::numeric) = (0)::numeric)))`
- `learning_courses_title_not_null`: `NOT NULL title`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_courses_id_language_code_key ON learning.learning_courses USING btree (id, language_code)`
- `CREATE UNIQUE INDEX learning_courses_pkey ON learning.learning_courses USING btree (id)`
- `CREATE UNIQUE INDEX learning_courses_slug_key ON learning.learning_courses USING btree (slug)`

## learning_curriculum_versions

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| language_code | character varying(10) | NO | — |
| framework_code | text | NO | — |
| edition | text | NO | — |
| source_url | text | NO | — |
| retrieved_on | date | NO | — |
| source_hash | text | NO | — |

Ràng buộc:

- `learning_curriculum_versions_edition_not_null`: `NOT NULL edition`
- `learning_curriculum_versions_framework_code_check`: `CHECK ((framework_code = ANY (ARRAY['hsk'::text, 'ielts_academic'::text, 'supplementary'::text])))`
- `learning_curriculum_versions_framework_code_not_null`: `NOT NULL framework_code`
- `learning_curriculum_versions_id_language_code_key`: `UNIQUE (id, language_code)`
- `learning_curriculum_versions_id_not_null`: `NOT NULL id`
- `learning_curriculum_versions_language_code_fkey`: `FOREIGN KEY (language_code) REFERENCES learning.learning_languages(code)`
- `learning_curriculum_versions_language_code_framework_code_e_key`: `UNIQUE (language_code, framework_code, edition)`
- `learning_curriculum_versions_language_code_not_null`: `NOT NULL language_code`
- `learning_curriculum_versions_pkey`: `PRIMARY KEY (id)`
- `learning_curriculum_versions_retrieved_on_not_null`: `NOT NULL retrieved_on`
- `learning_curriculum_versions_source_hash_check`: `CHECK ((source_hash ~ '^[a-f0-9]{64}$'::text))`
- `learning_curriculum_versions_source_hash_not_null`: `NOT NULL source_hash`
- `learning_curriculum_versions_source_url_not_null`: `NOT NULL source_url`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_curriculum_versions_id_language_code_key ON learning.learning_curriculum_versions USING btree (id, language_code)`
- `CREATE UNIQUE INDEX learning_curriculum_versions_language_code_framework_code_e_key ON learning.learning_curriculum_versions USING btree (language_code, framework_code, edition)`
- `CREATE UNIQUE INDEX learning_curriculum_versions_pkey ON learning.learning_curriculum_versions USING btree (id)`

## learning_device_tokens

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| installation_id | uuid | NO | — |
| token | text | YES | — |
| platform | text | NO | 'android'::text |
| enabled | boolean | NO | true |
| last_seen_at | timestamp with time zone | NO | now() |
| revoked_at | timestamp with time zone | YES | — |
| session_id | uuid | YES | — |

Ràng buộc:

- `learning_device_tokens_enabled_not_null`: `NOT NULL enabled`
- `learning_device_tokens_id_not_null`: `NOT NULL id`
- `learning_device_tokens_id_user_id_key`: `UNIQUE (id, user_id)`
- `learning_device_tokens_installation_id_not_null`: `NOT NULL installation_id`
- `learning_device_tokens_last_seen_at_not_null`: `NOT NULL last_seen_at`
- `learning_device_tokens_pkey`: `PRIMARY KEY (id)`
- `learning_device_tokens_platform_check`: `CHECK ((platform = 'android'::text))`
- `learning_device_tokens_platform_not_null`: `NOT NULL platform`
- `learning_device_tokens_session_id_fkey`: `FOREIGN KEY (session_id) REFERENCES learning.learning_auth_sessions(id)`
- `learning_device_tokens_state_check`: `CHECK (((enabled AND (token IS NOT NULL) AND (revoked_at IS NULL)) OR ((NOT enabled) AND (token IS NULL) AND (revoked_at IS NOT NULL))))`
- `learning_device_tokens_token_length`: `CHECK (((length(token) >= 1) AND (length(token) <= 4096)))`
- `learning_device_tokens_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_device_tokens_user_id_installation_id_key`: `UNIQUE (user_id, installation_id)`
- `learning_device_tokens_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_device_token_unique ON learning.learning_device_tokens USING btree (token) WHERE (token IS NOT NULL)`
- `CREATE INDEX learning_device_tokens_active ON learning.learning_device_tokens USING btree (user_id, last_seen_at) WHERE enabled`
- `CREATE UNIQUE INDEX learning_device_tokens_id_user_id_key ON learning.learning_device_tokens USING btree (id, user_id)`
- `CREATE UNIQUE INDEX learning_device_tokens_pkey ON learning.learning_device_tokens USING btree (id)`
- `CREATE INDEX learning_device_tokens_session ON learning.learning_device_tokens USING btree (session_id) WHERE enabled`
- `CREATE UNIQUE INDEX learning_device_tokens_user_id_installation_id_key ON learning.learning_device_tokens USING btree (user_id, installation_id)`
- `CREATE UNIQUE INDEX learning_one_device_account ON learning.learning_device_tokens USING btree (installation_id) WHERE enabled`

## learning_enrollments

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| joined_at | timestamp with time zone | NO | now() |
| daily_goal_minutes | integer | NO | 15 |
| last_lesson_id | uuid | YES | — |

Ràng buộc:

- `learning_enrollments_course_id_fkey`: `FOREIGN KEY (course_id) REFERENCES learning.learning_courses(id)`
- `learning_enrollments_course_id_not_null`: `NOT NULL course_id`
- `learning_enrollments_daily_goal_minutes_check`: `CHECK (((daily_goal_minutes >= 5) AND (daily_goal_minutes <= 120)))`
- `learning_enrollments_daily_goal_minutes_not_null`: `NOT NULL daily_goal_minutes`
- `learning_enrollments_joined_at_not_null`: `NOT NULL joined_at`
- `learning_enrollments_last_lesson_id_course_id_fkey`: `FOREIGN KEY (last_lesson_id, course_id) REFERENCES learning.learning_lessons(id, course_id)`
- `learning_enrollments_pkey`: `PRIMARY KEY (user_id, course_id)`
- `learning_enrollments_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_enrollments_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_enrollments_pkey ON learning.learning_enrollments USING btree (user_id, course_id)`

## learning_exercise_keys

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| exercise_id | uuid | NO | — |
| grading | jsonb | NO | — |
| explanation | text | NO | — |
| normalization_policy | jsonb | NO | '{}'::jsonb |

Ràng buộc:

- `learning_exercise_keys_exercise_id_fkey`: `FOREIGN KEY (exercise_id) REFERENCES learning.learning_exercises(id)`
- `learning_exercise_keys_exercise_id_not_null`: `NOT NULL exercise_id`
- `learning_exercise_keys_explanation_not_null`: `NOT NULL explanation`
- `learning_exercise_keys_grading_check`: `CHECK ((jsonb_typeof(grading) = 'object'::text))`
- `learning_exercise_keys_grading_not_null`: `NOT NULL grading`
- `learning_exercise_keys_normalization_policy_check`: `CHECK ((jsonb_typeof(normalization_policy) = 'object'::text))`
- `learning_exercise_keys_normalization_policy_not_null`: `NOT NULL normalization_policy`
- `learning_exercise_keys_pkey`: `PRIMARY KEY (exercise_id)`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_exercise_keys_pkey ON learning.learning_exercise_keys USING btree (exercise_id)`

## learning_exercises

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| lesson_id | uuid | NO | — |
| course_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| stimulus_id | uuid | YES | — |
| type | text | NO | — |
| skill | text | NO | — |
| difficulty | text | NO | — |
| prompt | text | NO | — |
| options | jsonb | NO | '[]'::jsonb |
| guidance | jsonb | NO | '{}'::jsonb |
| estimated_minutes | integer | NO | — |
| position | integer | NO | — |
| grammar_point_id | uuid | YES | — |

Ràng buộc:

- `learning_exercise_grammar_point_fkey`: `FOREIGN KEY (grammar_point_id, language_code) REFERENCES learning.learning_grammar_points(id, language_code)`
- `learning_exercises_course_id_not_null`: `NOT NULL course_id`
- `learning_exercises_difficulty_check`: `CHECK ((difficulty = ANY (ARRAY['basic'::text, 'intermediate'::text, 'advanced'::text])))`
- `learning_exercises_difficulty_not_null`: `NOT NULL difficulty`
- `learning_exercises_estimated_minutes_check`: `CHECK (((estimated_minutes >= 1) AND (estimated_minutes <= 180)))`
- `learning_exercises_estimated_minutes_not_null`: `NOT NULL estimated_minutes`
- `learning_exercises_guidance_check`: `CHECK ((jsonb_typeof(guidance) = 'object'::text))`
- `learning_exercises_guidance_not_null`: `NOT NULL guidance`
- `learning_exercises_id_course_id_key`: `UNIQUE (id, course_id)`
- `learning_exercises_id_language_code_key`: `UNIQUE (id, language_code)`
- `learning_exercises_id_lesson_id_key`: `UNIQUE (id, lesson_id)`
- `learning_exercises_id_not_null`: `NOT NULL id`
- `learning_exercises_language_code_not_null`: `NOT NULL language_code`
- `learning_exercises_lesson_id_course_id_fkey`: `FOREIGN KEY (lesson_id, course_id) REFERENCES learning.learning_lessons(id, course_id)`
- `learning_exercises_lesson_id_language_code_fkey`: `FOREIGN KEY (lesson_id, language_code) REFERENCES learning.learning_lessons(id, language_code)`
- `learning_exercises_lesson_id_not_null`: `NOT NULL lesson_id`
- `learning_exercises_lesson_id_position_key`: `UNIQUE (lesson_id, "position")`
- `learning_exercises_options_check`: `CHECK ((jsonb_typeof(options) = 'array'::text))`
- `learning_exercises_options_not_null`: `NOT NULL options`
- `learning_exercises_pkey`: `PRIMARY KEY (id)`
- `learning_exercises_position_check`: `CHECK (("position" > 0))`
- `learning_exercises_position_not_null`: `NOT NULL "position"`
- `learning_exercises_prompt_not_null`: `NOT NULL prompt`
- `learning_exercises_skill_check`: `CHECK ((skill = ANY (ARRAY['listening'::text, 'reading'::text, 'writing'::text, 'speaking'::text, 'vocabulary'::text, 'grammar'::text, 'handwriting'::text])))`
- `learning_exercises_skill_not_null`: `NOT NULL skill`
- `learning_exercises_type_check`: `CHECK ((type = ANY (ARRAY['multiple_choice'::text, 'matching'::text, 'ordering'::text, 'short_answer'::text, 'true_false_not_given'::text, 'writing'::text, 'speaking'::text, 'handwriting'::text])))`
- `learning_exercises_type_not_null`: `NOT NULL type`

Chỉ mục:

- `CREATE INDEX learning_exercises_grammar_point ON learning.learning_exercises USING btree (grammar_point_id) WHERE (grammar_point_id IS NOT NULL)`
- `CREATE UNIQUE INDEX learning_exercises_id_course_id_key ON learning.learning_exercises USING btree (id, course_id)`
- `CREATE UNIQUE INDEX learning_exercises_id_language_code_key ON learning.learning_exercises USING btree (id, language_code)`
- `CREATE UNIQUE INDEX learning_exercises_id_lesson_id_key ON learning.learning_exercises USING btree (id, lesson_id)`
- `CREATE UNIQUE INDEX learning_exercises_lesson_id_position_key ON learning.learning_exercises USING btree (lesson_id, "position")`
- `CREATE UNIQUE INDEX learning_exercises_pkey ON learning.learning_exercises USING btree (id)`

## learning_game_sessions

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| topic_id | uuid | NO | — |
| mode | text | NO | — |
| client_request_id | uuid | NO | — |
| question_snapshot | jsonb | NO | — |
| started_at | timestamp with time zone | NO | now() |
| expires_at | timestamp with time zone | NO | — |
| finished_at | timestamp with time zone | YES | — |
| status | text | NO | 'in_progress'::text |
| score | integer | YES | — |
| answers | jsonb | NO | '[]'::jsonb |

Ràng buộc:

- `learning_game_sessions_answers_check`: `CHECK ((jsonb_typeof(answers) = 'array'::text))`
- `learning_game_sessions_answers_not_null`: `NOT NULL answers`
- `learning_game_sessions_check`: `CHECK ((expires_at > started_at))`
- `learning_game_sessions_check1`: `CHECK (((status <> 'in_progress'::text) OR ((score IS NULL) AND (finished_at IS NULL))))`
- `learning_game_sessions_check2`: `CHECK (((status = 'in_progress'::text) OR ((score IS NOT NULL) AND (finished_at IS NOT NULL))))`
- `learning_game_sessions_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_game_sessions_course_id_language_code_fkey`: `FOREIGN KEY (course_id, language_code) REFERENCES learning.learning_courses(id, language_code)`
- `learning_game_sessions_course_id_not_null`: `NOT NULL course_id`
- `learning_game_sessions_expires_at_not_null`: `NOT NULL expires_at`
- `learning_game_sessions_id_not_null`: `NOT NULL id`
- `learning_game_sessions_id_user_id_course_id_key`: `UNIQUE (id, user_id, course_id)`
- `learning_game_sessions_language_code_not_null`: `NOT NULL language_code`
- `learning_game_sessions_mode_check`: `CHECK ((mode = ANY (ARRAY['matching'::text, 'quick_quiz'::text])))`
- `learning_game_sessions_mode_not_null`: `NOT NULL mode`
- `learning_game_sessions_pkey`: `PRIMARY KEY (id)`
- `learning_game_sessions_question_snapshot_check`: `CHECK ((jsonb_typeof(question_snapshot) = 'array'::text))`
- `learning_game_sessions_question_snapshot_not_null`: `NOT NULL question_snapshot`
- `learning_game_sessions_score_check`: `CHECK (((score >= 0) AND (score <= 100)))`
- `learning_game_sessions_started_at_not_null`: `NOT NULL started_at`
- `learning_game_sessions_status_check`: `CHECK ((status = ANY (ARRAY['in_progress'::text, 'completed'::text, 'expired'::text])))`
- `learning_game_sessions_status_not_null`: `NOT NULL status`
- `learning_game_sessions_topic_id_language_code_fkey`: `FOREIGN KEY (topic_id, language_code) REFERENCES learning.learning_topics(id, language_code)`
- `learning_game_sessions_topic_id_not_null`: `NOT NULL topic_id`
- `learning_game_sessions_user_id_client_request_id_key`: `UNIQUE (user_id, client_request_id)`
- `learning_game_sessions_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_game_sessions_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_game_sessions_id_user_id_course_id_key ON learning.learning_game_sessions USING btree (id, user_id, course_id)`
- `CREATE UNIQUE INDEX learning_game_sessions_pkey ON learning.learning_game_sessions USING btree (id)`
- `CREATE UNIQUE INDEX learning_game_sessions_user_id_client_request_id_key ON learning.learning_game_sessions USING btree (user_id, client_request_id)`

## learning_grammar_points

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| language_code | character varying(10) | NO | — |
| stable_key | text | NO | — |
| title | text | NO | — |
| difficulty | text | NO | — |
| explanation | text | NO | — |
| import_id | uuid | NO | — |
| examples | jsonb | NO | '[]'::jsonb |

Ràng buộc:

- `learning_grammar_points_difficulty_check`: `CHECK ((difficulty = ANY (ARRAY['basic'::text, 'intermediate'::text, 'advanced'::text])))`
- `learning_grammar_points_difficulty_not_null`: `NOT NULL difficulty`
- `learning_grammar_points_examples_check`: `CHECK ((jsonb_typeof(examples) = 'array'::text))`
- `learning_grammar_points_examples_not_null`: `NOT NULL examples`
- `learning_grammar_points_explanation_not_null`: `NOT NULL explanation`
- `learning_grammar_points_id_language_code_key`: `UNIQUE (id, language_code)`
- `learning_grammar_points_id_not_null`: `NOT NULL id`
- `learning_grammar_points_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_grammar_points_import_id_not_null`: `NOT NULL import_id`
- `learning_grammar_points_language_code_fkey`: `FOREIGN KEY (language_code) REFERENCES learning.learning_languages(code)`
- `learning_grammar_points_language_code_not_null`: `NOT NULL language_code`
- `learning_grammar_points_language_code_stable_key_key`: `UNIQUE (language_code, stable_key)`
- `learning_grammar_points_pkey`: `PRIMARY KEY (id)`
- `learning_grammar_points_stable_key_not_null`: `NOT NULL stable_key`
- `learning_grammar_points_title_not_null`: `NOT NULL title`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_grammar_points_id_language_code_key ON learning.learning_grammar_points USING btree (id, language_code)`
- `CREATE UNIQUE INDEX learning_grammar_points_language_code_stable_key_key ON learning.learning_grammar_points USING btree (language_code, stable_key)`
- `CREATE UNIQUE INDEX learning_grammar_points_pkey ON learning.learning_grammar_points USING btree (id)`

## learning_languages

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| code | character varying(10) | NO | — |
| name | text | NO | — |
| enabled | boolean | NO | true |
| capabilities | jsonb | NO | '{}'::jsonb |

Ràng buộc:

- `learning_languages_capabilities_check`: `CHECK ((jsonb_typeof(capabilities) = 'object'::text))`
- `learning_languages_capabilities_not_null`: `NOT NULL capabilities`
- `learning_languages_code_not_null`: `NOT NULL code`
- `learning_languages_enabled_not_null`: `NOT NULL enabled`
- `learning_languages_name_not_null`: `NOT NULL name`
- `learning_languages_pkey`: `PRIMARY KEY (code)`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_languages_pkey ON learning.learning_languages USING btree (code)`

## learning_lesson_lexemes

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| lesson_id | uuid | NO | — |
| lexeme_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| position | integer | NO | — |

Ràng buộc:

- `learning_lesson_lexemes_language_code_not_null`: `NOT NULL language_code`
- `learning_lesson_lexemes_lesson_id_language_code_fkey`: `FOREIGN KEY (lesson_id, language_code) REFERENCES learning.learning_lessons(id, language_code)`
- `learning_lesson_lexemes_lesson_id_not_null`: `NOT NULL lesson_id`
- `learning_lesson_lexemes_lesson_id_position_key`: `UNIQUE (lesson_id, "position")`
- `learning_lesson_lexemes_lexeme_id_language_code_fkey`: `FOREIGN KEY (lexeme_id, language_code) REFERENCES learning.learning_lexemes(id, language_code)`
- `learning_lesson_lexemes_lexeme_id_not_null`: `NOT NULL lexeme_id`
- `learning_lesson_lexemes_pkey`: `PRIMARY KEY (lesson_id, lexeme_id)`
- `learning_lesson_lexemes_position_check`: `CHECK (("position" > 0))`
- `learning_lesson_lexemes_position_not_null`: `NOT NULL "position"`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_lesson_lexemes_lesson_id_position_key ON learning.learning_lesson_lexemes USING btree (lesson_id, "position")`
- `CREATE UNIQUE INDEX learning_lesson_lexemes_pkey ON learning.learning_lesson_lexemes USING btree (lesson_id, lexeme_id)`
- `CREATE INDEX learning_lexeme_lessons ON learning.learning_lesson_lexemes USING btree (lexeme_id, lesson_id)`

## learning_lesson_prerequisites

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| lesson_id | uuid | NO | — |
| prerequisite_id | uuid | NO | — |
| course_id | uuid | NO | — |

Ràng buộc:

- `learning_lesson_prerequisites_check`: `CHECK ((lesson_id <> prerequisite_id))`
- `learning_lesson_prerequisites_course_id_not_null`: `NOT NULL course_id`
- `learning_lesson_prerequisites_lesson_id_course_id_fkey`: `FOREIGN KEY (lesson_id, course_id) REFERENCES learning.learning_lessons(id, course_id)`
- `learning_lesson_prerequisites_lesson_id_not_null`: `NOT NULL lesson_id`
- `learning_lesson_prerequisites_pkey`: `PRIMARY KEY (lesson_id, prerequisite_id)`
- `learning_lesson_prerequisites_prerequisite_id_course_id_fkey`: `FOREIGN KEY (prerequisite_id, course_id) REFERENCES learning.learning_lessons(id, course_id)`
- `learning_lesson_prerequisites_prerequisite_id_not_null`: `NOT NULL prerequisite_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_lesson_prerequisites_pkey ON learning.learning_lesson_prerequisites USING btree (lesson_id, prerequisite_id)`

## learning_lessons

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| unit_id | uuid | NO | — |
| course_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| stable_key | text | NO | — |
| revision | integer | NO | — |
| supersedes_id | uuid | YES | — |
| title | text | NO | — |
| skill | text | NO | — |
| purpose | text | NO | 'lesson'::text |
| content | jsonb | NO | '{}'::jsonb |
| position | integer | NO | — |
| estimated_minutes | integer | NO | — |
| status | text | NO | 'draft'::text |
| import_id | uuid | NO | — |
| published_at | timestamp with time zone | YES | — |

Ràng buộc:

- `learning_lessons_check`: `CHECK (((status <> 'published'::text) OR (published_at IS NOT NULL)))`
- `learning_lessons_content_check`: `CHECK ((jsonb_typeof(content) = 'object'::text))`
- `learning_lessons_content_not_null`: `NOT NULL content`
- `learning_lessons_course_id_language_code_fkey`: `FOREIGN KEY (course_id, language_code) REFERENCES learning.learning_courses(id, language_code)`
- `learning_lessons_course_id_not_null`: `NOT NULL course_id`
- `learning_lessons_course_id_stable_key_revision_key`: `UNIQUE (course_id, stable_key, revision)`
- `learning_lessons_estimated_minutes_check`: `CHECK (((estimated_minutes >= 1) AND (estimated_minutes <= 180)))`
- `learning_lessons_estimated_minutes_not_null`: `NOT NULL estimated_minutes`
- `learning_lessons_id_course_id_key`: `UNIQUE (id, course_id)`
- `learning_lessons_id_language_code_key`: `UNIQUE (id, language_code)`
- `learning_lessons_id_not_null`: `NOT NULL id`
- `learning_lessons_id_revision_key`: `UNIQUE (id, revision)`
- `learning_lessons_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_lessons_import_id_not_null`: `NOT NULL import_id`
- `learning_lessons_language_code_not_null`: `NOT NULL language_code`
- `learning_lessons_pkey`: `PRIMARY KEY (id)`
- `learning_lessons_position_check`: `CHECK (("position" > 0))`
- `learning_lessons_position_not_null`: `NOT NULL "position"`
- `learning_lessons_purpose_check`: `CHECK ((purpose = ANY (ARRAY['lesson'::text, 'supplementary'::text, 'assessment_bank'::text])))`
- `learning_lessons_purpose_not_null`: `NOT NULL purpose`
- `learning_lessons_revision_check`: `CHECK ((revision > 0))`
- `learning_lessons_revision_not_null`: `NOT NULL revision`
- `learning_lessons_skill_check`: `CHECK ((skill = ANY (ARRAY['listening'::text, 'reading'::text, 'writing'::text, 'speaking'::text, 'vocabulary'::text, 'grammar'::text, 'mixed'::text, 'handwriting'::text])))`
- `learning_lessons_skill_not_null`: `NOT NULL skill`
- `learning_lessons_stable_key_not_null`: `NOT NULL stable_key`
- `learning_lessons_status_check`: `CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])))`
- `learning_lessons_status_not_null`: `NOT NULL status`
- `learning_lessons_supersedes_id_fkey`: `FOREIGN KEY (supersedes_id) REFERENCES learning.learning_lessons(id)`
- `learning_lessons_title_not_null`: `NOT NULL title`
- `learning_lessons_unit_id_course_id_fkey`: `FOREIGN KEY (unit_id, course_id) REFERENCES learning.learning_units(id, course_id)`
- `learning_lessons_unit_id_not_null`: `NOT NULL unit_id`

Chỉ mục:

- `CREATE INDEX learning_lesson_listing ON learning.learning_lessons USING btree (course_id, status, purpose, unit_id, "position")`
- `CREATE UNIQUE INDEX learning_lesson_live_slot ON learning.learning_lessons USING btree (unit_id, "position") WHERE (status = 'published'::text)`
- `CREATE UNIQUE INDEX learning_lessons_course_id_stable_key_revision_key ON learning.learning_lessons USING btree (course_id, stable_key, revision)`
- `CREATE UNIQUE INDEX learning_lessons_id_course_id_key ON learning.learning_lessons USING btree (id, course_id)`
- `CREATE UNIQUE INDEX learning_lessons_id_language_code_key ON learning.learning_lessons USING btree (id, language_code)`
- `CREATE UNIQUE INDEX learning_lessons_id_revision_key ON learning.learning_lessons USING btree (id, revision)`
- `CREATE UNIQUE INDEX learning_lessons_pkey ON learning.learning_lessons USING btree (id)`

## learning_lexemes

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| language_code | character varying(10) | NO | — |
| stable_key | text | NO | — |
| text | text | NO | — |
| normalized_text | text | NO | — |
| pronunciation | text | YES | — |
| normalized_pronunciation | text | YES | — |
| pronunciation_type | text | YES | — |
| attributes | jsonb | NO | '{}'::jsonb |
| import_id | uuid | NO | — |

Ràng buộc:

- `learning_lexemes_attributes_check`: `CHECK ((jsonb_typeof(attributes) = 'object'::text))`
- `learning_lexemes_attributes_not_null`: `NOT NULL attributes`
- `learning_lexemes_id_language_code_key`: `UNIQUE (id, language_code)`
- `learning_lexemes_id_not_null`: `NOT NULL id`
- `learning_lexemes_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_lexemes_import_id_not_null`: `NOT NULL import_id`
- `learning_lexemes_language_code_fkey`: `FOREIGN KEY (language_code) REFERENCES learning.learning_languages(code)`
- `learning_lexemes_language_code_not_null`: `NOT NULL language_code`
- `learning_lexemes_language_code_stable_key_key`: `UNIQUE (language_code, stable_key)`
- `learning_lexemes_normalized_text_not_null`: `NOT NULL normalized_text`
- `learning_lexemes_pkey`: `PRIMARY KEY (id)`
- `learning_lexemes_pronunciation_type_check`: `CHECK ((pronunciation_type = ANY (ARRAY['pinyin'::text, 'ipa'::text])))`
- `learning_lexemes_stable_key_not_null`: `NOT NULL stable_key`
- `learning_lexemes_text_not_null`: `NOT NULL text`

Chỉ mục:

- `CREATE INDEX learning_lexeme_lookup ON learning.learning_lexemes USING btree (language_code, normalized_text text_pattern_ops)`
- `CREATE INDEX learning_lexeme_pronunciation ON learning.learning_lexemes USING btree (language_code, normalized_pronunciation text_pattern_ops)`
- `CREATE UNIQUE INDEX learning_lexemes_id_language_code_key ON learning.learning_lexemes USING btree (id, language_code)`
- `CREATE UNIQUE INDEX learning_lexemes_language_code_stable_key_key ON learning.learning_lexemes USING btree (language_code, stable_key)`
- `CREATE UNIQUE INDEX learning_lexemes_pkey ON learning.learning_lexemes USING btree (id)`

## learning_local_credentials

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| user_id | uuid | NO | — |
| password_hash | text | NO | — |
| email_verified_at | timestamp with time zone | YES | — |
| created_at | timestamp with time zone | NO | now() |
| updated_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_local_credentials_created_at_not_null`: `NOT NULL created_at`
- `learning_local_credentials_password_hash_not_null`: `NOT NULL password_hash`
- `learning_local_credentials_pkey`: `PRIMARY KEY (user_id)`
- `learning_local_credentials_updated_at_not_null`: `NOT NULL updated_at`
- `learning_local_credentials_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_local_credentials_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_local_credentials_pkey ON learning.learning_local_credentials USING btree (user_id)`

## learning_meanings

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| lexeme_id | uuid | NO | — |
| locale | character varying(10) | NO | 'vi'::character varying |
| sense_index | integer | NO | — |
| gloss | text | NO | — |
| part_of_speech | text | YES | — |
| import_id | uuid | YES | — |

Ràng buộc:

- `learning_meanings_gloss_not_null`: `NOT NULL gloss`
- `learning_meanings_id_not_null`: `NOT NULL id`
- `learning_meanings_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_meanings_lexeme_id_fkey`: `FOREIGN KEY (lexeme_id) REFERENCES learning.learning_lexemes(id)`
- `learning_meanings_lexeme_id_locale_sense_index_key`: `UNIQUE (lexeme_id, locale, sense_index)`
- `learning_meanings_lexeme_id_not_null`: `NOT NULL lexeme_id`
- `learning_meanings_locale_not_null`: `NOT NULL locale`
- `learning_meanings_pkey`: `PRIMARY KEY (id)`
- `learning_meanings_sense_index_check`: `CHECK ((sense_index > 0))`
- `learning_meanings_sense_index_not_null`: `NOT NULL sense_index`

Chỉ mục:

- `CREATE INDEX learning_gloss_search ON learning.learning_meanings USING gin (to_tsvector('simple'::regconfig, gloss))`
- `CREATE INDEX learning_meanings_import ON learning.learning_meanings USING btree (import_id) WHERE (import_id IS NOT NULL)`
- `CREATE UNIQUE INDEX learning_meanings_lexeme_id_locale_sense_index_key ON learning.learning_meanings USING btree (lexeme_id, locale, sense_index)`
- `CREATE UNIQUE INDEX learning_meanings_pkey ON learning.learning_meanings USING btree (id)`

## learning_media_objects

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| owner_id | uuid | NO | — |
| purpose | text | NO | — |
| storage_key | text | NO | — |
| content_type | text | NO | — |
| size_bytes | bigint | NO | — |
| duration_ms | integer | YES | — |
| status | text | NO | 'pending'::text |
| consented_at | timestamp with time zone | NO | — |
| created_at | timestamp with time zone | NO | now() |
| expires_at | timestamp with time zone | NO | — |
| deleted_at | timestamp with time zone | YES | — |

Ràng buộc:

- `learning_media_objects_check`: `CHECK ((expires_at > created_at))`
- `learning_media_objects_check1`: `CHECK (((purpose <> 'pronunciation'::text) OR (expires_at <= (created_at + '24:00:00'::interval))))`
- `learning_media_objects_check2`: `CHECK (((status <> 'ready'::text) OR (duration_ms IS NOT NULL)))`
- `learning_media_objects_check3`: `CHECK (((status = 'deleted'::text) = (deleted_at IS NOT NULL)))`
- `learning_media_objects_consented_at_not_null`: `NOT NULL consented_at`
- `learning_media_objects_content_type_check`: `CHECK ((content_type = ANY (ARRAY['audio/mp4'::text, 'audio/aac'::text, 'audio/wav'::text])))`
- `learning_media_objects_content_type_not_null`: `NOT NULL content_type`
- `learning_media_objects_created_at_not_null`: `NOT NULL created_at`
- `learning_media_objects_duration_ms_check`: `CHECK (((duration_ms >= 1) AND (duration_ms <= 300000)))`
- `learning_media_objects_expires_at_not_null`: `NOT NULL expires_at`
- `learning_media_objects_id_not_null`: `NOT NULL id`
- `learning_media_objects_id_owner_id_purpose_key`: `UNIQUE (id, owner_id, purpose)`
- `learning_media_objects_owner_id_fkey`: `FOREIGN KEY (owner_id) REFERENCES learning.learning_users(id)`
- `learning_media_objects_owner_id_not_null`: `NOT NULL owner_id`
- `learning_media_objects_pkey`: `PRIMARY KEY (id)`
- `learning_media_objects_purpose_check`: `CHECK ((purpose = ANY (ARRAY['pronunciation'::text, 'assessment'::text])))`
- `learning_media_objects_purpose_not_null`: `NOT NULL purpose`
- `learning_media_objects_size_bytes_check`: `CHECK (((size_bytes >= 1) AND (size_bytes <= 10485760)))`
- `learning_media_objects_size_bytes_not_null`: `NOT NULL size_bytes`
- `learning_media_objects_status_check`: `CHECK ((status = ANY (ARRAY['pending'::text, 'ready'::text, 'rejected'::text, 'deleted'::text])))`
- `learning_media_objects_status_not_null`: `NOT NULL status`
- `learning_media_objects_storage_key_key`: `UNIQUE (storage_key)`
- `learning_media_objects_storage_key_not_null`: `NOT NULL storage_key`

Chỉ mục:

- `CREATE INDEX learning_media_cleanup ON learning.learning_media_objects USING btree (expires_at) WHERE (status <> 'deleted'::text)`
- `CREATE UNIQUE INDEX learning_media_objects_id_owner_id_purpose_key ON learning.learning_media_objects USING btree (id, owner_id, purpose)`
- `CREATE UNIQUE INDEX learning_media_objects_pkey ON learning.learning_media_objects USING btree (id)`
- `CREATE UNIQUE INDEX learning_media_objects_storage_key_key ON learning.learning_media_objects USING btree (storage_key)`
- `CREATE INDEX learning_media_owner_live ON learning.learning_media_objects USING btree (owner_id) WHERE (status <> 'deleted'::text)`

## learning_notification_deliveries

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| event_id | uuid | NO | — |
| device_id | uuid | NO | — |
| user_id | uuid | NO | — |
| status | text | NO | 'pending'::text |
| retry_count | integer | NO | 0 |
| claim_until | timestamp with time zone | YES | — |
| next_attempt_at | timestamp with time zone | NO | now() |
| gateway_message_id | text | YES | — |
| gateway_accepted_at | timestamp with time zone | YES | — |
| displayed_at | timestamp with time zone | YES | — |
| opened_at | timestamp with time zone | YES | — |
| error_code | text | YES | — |

Ràng buộc:

- `learning_notification_deliveries_device_id_not_null`: `NOT NULL device_id`
- `learning_notification_deliveries_device_id_user_id_fkey`: `FOREIGN KEY (device_id, user_id) REFERENCES learning.learning_device_tokens(id, user_id)`
- `learning_notification_deliveries_event_id_device_id_key`: `UNIQUE (event_id, device_id)`
- `learning_notification_deliveries_event_id_not_null`: `NOT NULL event_id`
- `learning_notification_deliveries_event_id_user_id_fkey`: `FOREIGN KEY (event_id, user_id) REFERENCES learning.learning_notification_events(id, user_id)`
- `learning_notification_deliveries_id_not_null`: `NOT NULL id`
- `learning_notification_deliveries_next_attempt_at_not_null`: `NOT NULL next_attempt_at`
- `learning_notification_deliveries_pkey`: `PRIMARY KEY (id)`
- `learning_notification_deliveries_retry_count_check`: `CHECK (((retry_count >= 0) AND (retry_count <= 3)))`
- `learning_notification_deliveries_retry_count_not_null`: `NOT NULL retry_count`
- `learning_notification_deliveries_status_check`: `CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'gateway_accepted'::text, 'device_confirmed'::text, 'failed'::text, 'cancelled'::text])))`
- `learning_notification_deliveries_status_not_null`: `NOT NULL status`
- `learning_notification_deliveries_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE INDEX learning_delivery_event ON learning.learning_notification_deliveries USING btree (event_id, status)`
- `CREATE INDEX learning_delivery_queue ON learning.learning_notification_deliveries USING btree (status, next_attempt_at)`
- `CREATE UNIQUE INDEX learning_notification_deliveries_event_id_device_id_key ON learning.learning_notification_deliveries USING btree (event_id, device_id)`
- `CREATE UNIQUE INDEX learning_notification_deliveries_pkey ON learning.learning_notification_deliveries USING btree (id)`

## learning_notification_events

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| task_id | uuid | NO | — |
| type | text | NO | — |
| schedule_version | integer | NO | — |
| event_key | text | NO | — |
| scheduled_at | timestamp with time zone | NO | — |
| expires_at | timestamp with time zone | NO | — |
| status | text | NO | 'pending'::text |
| claim_until | timestamp with time zone | YES | — |
| retry_count | integer | NO | 0 |
| next_attempt_at | timestamp with time zone | NO | — |
| created_at | timestamp with time zone | NO | now() |
| error_code | text | YES | — |

Ràng buộc:

- `learning_notification_events_check`: `CHECK ((expires_at > scheduled_at))`
- `learning_notification_events_check1`: `CHECK ((event_key = (((((((user_id)::text || '/'::text) || (task_id)::text) || '/'::text) || type) || '/'::text) || (schedule_version)::text)))`
- `learning_notification_events_created_at_not_null`: `NOT NULL created_at`
- `learning_notification_events_error_code_check`: `CHECK (((error_code IS NULL) OR ((length(error_code) >= 1) AND (length(error_code) <= 80))))`
- `learning_notification_events_event_key_key`: `UNIQUE (event_key)`
- `learning_notification_events_event_key_not_null`: `NOT NULL event_key`
- `learning_notification_events_expires_at_not_null`: `NOT NULL expires_at`
- `learning_notification_events_id_not_null`: `NOT NULL id`
- `learning_notification_events_id_user_id_key`: `UNIQUE (id, user_id)`
- `learning_notification_events_next_attempt_at_not_null`: `NOT NULL next_attempt_at`
- `learning_notification_events_pkey`: `PRIMARY KEY (id)`
- `learning_notification_events_retry_count_check`: `CHECK (((retry_count >= 0) AND (retry_count <= 3)))`
- `learning_notification_events_retry_count_not_null`: `NOT NULL retry_count`
- `learning_notification_events_schedule_version_check`: `CHECK ((schedule_version > 0))`
- `learning_notification_events_schedule_version_not_null`: `NOT NULL schedule_version`
- `learning_notification_events_scheduled_at_not_null`: `NOT NULL scheduled_at`
- `learning_notification_events_status_check`: `CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'cancelled'::text, 'skipped'::text])))`
- `learning_notification_events_status_not_null`: `NOT NULL status`
- `learning_notification_events_task_id_not_null`: `NOT NULL task_id`
- `learning_notification_events_task_id_user_id_fkey`: `FOREIGN KEY (task_id, user_id) REFERENCES learning.learning_plan_tasks(id, user_id)`
- `learning_notification_events_type_check`: `CHECK ((type = ANY (ARRAY['study_reminder'::text, 'due_reminder'::text, 'overdue_reminder'::text])))`
- `learning_notification_events_type_not_null`: `NOT NULL type`
- `learning_notification_events_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_notification_events_user_id_not_null`: `NOT NULL user_id`
- `learning_notification_events_user_id_task_id_type_schedule__key`: `UNIQUE (user_id, task_id, type, schedule_version)`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_notification_events_event_key_key ON learning.learning_notification_events USING btree (event_key)`
- `CREATE UNIQUE INDEX learning_notification_events_id_user_id_key ON learning.learning_notification_events USING btree (id, user_id)`
- `CREATE UNIQUE INDEX learning_notification_events_pkey ON learning.learning_notification_events USING btree (id)`
- `CREATE UNIQUE INDEX learning_notification_events_user_id_task_id_type_schedule__key ON learning.learning_notification_events USING btree (user_id, task_id, type, schedule_version)`
- `CREATE INDEX learning_notification_history ON learning.learning_notification_events USING btree (user_id, scheduled_at DESC, id DESC)`
- `CREATE INDEX learning_notification_queue ON learning.learning_notification_events USING btree (status, next_attempt_at, scheduled_at)`

## learning_oauth_requests

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| state_hash | text | NO | — |
| nonce | text | NO | — |
| code_verifier | text | NO | — |
| expires_at | timestamp with time zone | NO | — |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_oauth_requests_code_verifier_not_null`: `NOT NULL code_verifier`
- `learning_oauth_requests_created_at_not_null`: `NOT NULL created_at`
- `learning_oauth_requests_expires_at_not_null`: `NOT NULL expires_at`
- `learning_oauth_requests_nonce_not_null`: `NOT NULL nonce`
- `learning_oauth_requests_pkey`: `PRIMARY KEY (state_hash)`
- `learning_oauth_requests_state_hash_not_null`: `NOT NULL state_hash`

Chỉ mục:

- `CREATE INDEX learning_oauth_requests_expiry_idx ON learning.learning_oauth_requests USING btree (expires_at)`
- `CREATE UNIQUE INDEX learning_oauth_requests_pkey ON learning.learning_oauth_requests USING btree (state_hash)`

## learning_plan_tasks

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| plan_id | uuid | NO | — |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| kind | text | NO | — |
| lesson_id | uuid | YES | — |
| assessment_id | uuid | YES | — |
| pronunciation_task_id | uuid | YES | — |
| scheduled_at | timestamp with time zone | NO | — |
| due_at | timestamp with time zone | NO | — |
| estimated_minutes | integer | NO | — |
| status | text | NO | 'scheduled'::text |
| version | integer | NO | 1 |
| schedule_version | integer | NO | 1 |
| completed_at | timestamp with time zone | YES | — |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_plan_tasks_assessment_id_course_id_fkey`: `FOREIGN KEY (assessment_id, course_id) REFERENCES learning.learning_assessments(id, course_id)`
- `learning_plan_tasks_check`: `CHECK ((due_at >= (scheduled_at + ((estimated_minutes)::double precision * '00:01:00'::interval))))`
- `learning_plan_tasks_check1`: `CHECK (((status = 'completed'::text) = (completed_at IS NOT NULL)))`
- `learning_plan_tasks_check2`: `CHECK ((((kind = 'lesson'::text) AND (lesson_id IS NOT NULL) AND (assessment_id IS NULL) AND (pronunciation_task_id IS NULL)) OR ((kind = 'assessment'::text) AND (assessment_id IS NOT NULL) AND (lesson_id IS NULL) AND (pronunciation_task_id IS NULL)) OR ((kind = 'pronunciation'::text) AND (pronunciation_task_id IS NOT NULL) AND (lesson_id IS NULL) AND (assessment_id IS NULL)) OR ((kind = 'review'::text) AND (num_nonnulls(lesson_id, assessment_id, pronunciation_task_id) = 0))))`
- `learning_plan_tasks_course_id_not_null`: `NOT NULL course_id`
- `learning_plan_tasks_created_at_not_null`: `NOT NULL created_at`
- `learning_plan_tasks_due_at_not_null`: `NOT NULL due_at`
- `learning_plan_tasks_estimated_minutes_check`: `CHECK (((estimated_minutes >= 1) AND (estimated_minutes <= 180)))`
- `learning_plan_tasks_estimated_minutes_not_null`: `NOT NULL estimated_minutes`
- `learning_plan_tasks_id_not_null`: `NOT NULL id`
- `learning_plan_tasks_id_user_id_course_id_assessment_id_key`: `UNIQUE (id, user_id, course_id, assessment_id)`
- `learning_plan_tasks_id_user_id_key`: `UNIQUE (id, user_id)`
- `learning_plan_tasks_kind_check`: `CHECK ((kind = ANY (ARRAY['lesson'::text, 'review'::text, 'assessment'::text, 'pronunciation'::text])))`
- `learning_plan_tasks_kind_not_null`: `NOT NULL kind`
- `learning_plan_tasks_lesson_id_course_id_fkey`: `FOREIGN KEY (lesson_id, course_id) REFERENCES learning.learning_lessons(id, course_id)`
- `learning_plan_tasks_pkey`: `PRIMARY KEY (id)`
- `learning_plan_tasks_plan_id_not_null`: `NOT NULL plan_id`
- `learning_plan_tasks_plan_id_user_id_course_id_fkey`: `FOREIGN KEY (plan_id, user_id, course_id) REFERENCES learning.learning_study_plans(id, user_id, course_id)`
- `learning_plan_tasks_pronunciation_task_id_course_id_fkey`: `FOREIGN KEY (pronunciation_task_id, course_id) REFERENCES learning.learning_pronunciation_tasks(id, course_id)`
- `learning_plan_tasks_schedule_version_check`: `CHECK ((schedule_version > 0))`
- `learning_plan_tasks_schedule_version_not_null`: `NOT NULL schedule_version`
- `learning_plan_tasks_scheduled_at_not_null`: `NOT NULL scheduled_at`
- `learning_plan_tasks_status_check`: `CHECK ((status = ANY (ARRAY['scheduled'::text, 'completed'::text, 'missed'::text, 'skipped'::text, 'cancelled'::text])))`
- `learning_plan_tasks_status_not_null`: `NOT NULL status`
- `learning_plan_tasks_user_id_not_null`: `NOT NULL user_id`
- `learning_plan_tasks_version_check`: `CHECK ((version > 0))`
- `learning_plan_tasks_version_not_null`: `NOT NULL version`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_plan_tasks_id_user_id_course_id_assessment_id_key ON learning.learning_plan_tasks USING btree (id, user_id, course_id, assessment_id)`
- `CREATE UNIQUE INDEX learning_plan_tasks_id_user_id_key ON learning.learning_plan_tasks USING btree (id, user_id)`
- `CREATE UNIQUE INDEX learning_plan_tasks_pkey ON learning.learning_plan_tasks USING btree (id)`
- `CREATE INDEX learning_plan_tasks_pronunciation ON learning.learning_plan_tasks USING btree (plan_id, pronunciation_task_id) WHERE (pronunciation_task_id IS NOT NULL)`
- `CREATE INDEX learning_task_calendar ON learning.learning_plan_tasks USING btree (user_id, status, scheduled_at)`
- `CREATE INDEX learning_tasks_by_course ON learning.learning_plan_tasks USING btree (user_id, course_id, scheduled_at)`
- `CREATE INDEX learning_tasks_by_plan ON learning.learning_plan_tasks USING btree (plan_id, due_at)`
- `CREATE INDEX learning_tasks_by_plan_start ON learning.learning_plan_tasks USING btree (plan_id, scheduled_at)`

## learning_practice_answers

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| session_id | uuid | NO | — |
| lesson_id | uuid | NO | — |
| exercise_id | uuid | NO | — |
| retry_of_answer_id | uuid | YES | — |
| client_request_id | uuid | NO | — |
| payload_hash | text | NO | — |
| answer | jsonb | NO | — |
| is_correct | boolean | NO | — |
| feedback | jsonb | NO | '{}'::jsonb |
| answered_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_practice_answers_answer_check`: `CHECK ((jsonb_typeof(answer) = ANY (ARRAY['string'::text, 'array'::text, 'object'::text, 'number'::text, 'boolean'::text])))`
- `learning_practice_answers_answer_not_null`: `NOT NULL answer`
- `learning_practice_answers_answered_at_not_null`: `NOT NULL answered_at`
- `learning_practice_answers_check`: `CHECK (((retry_of_answer_id IS NULL) OR (retry_of_answer_id <> id)))`
- `learning_practice_answers_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_practice_answers_exercise_id_lesson_id_fkey`: `FOREIGN KEY (exercise_id, lesson_id) REFERENCES learning.learning_exercises(id, lesson_id)`
- `learning_practice_answers_exercise_id_not_null`: `NOT NULL exercise_id`
- `learning_practice_answers_feedback_check`: `CHECK ((jsonb_typeof(feedback) = 'object'::text))`
- `learning_practice_answers_feedback_not_null`: `NOT NULL feedback`
- `learning_practice_answers_id_not_null`: `NOT NULL id`
- `learning_practice_answers_id_session_id_exercise_id_key`: `UNIQUE (id, session_id, exercise_id)`
- `learning_practice_answers_is_correct_not_null`: `NOT NULL is_correct`
- `learning_practice_answers_lesson_id_not_null`: `NOT NULL lesson_id`
- `learning_practice_answers_payload_hash_check`: `CHECK ((payload_hash ~ '^[a-f0-9]{64}$'::text))`
- `learning_practice_answers_payload_hash_not_null`: `NOT NULL payload_hash`
- `learning_practice_answers_pkey`: `PRIMARY KEY (id)`
- `learning_practice_answers_retry_of_answer_id_key`: `UNIQUE (retry_of_answer_id)`
- `learning_practice_answers_retry_of_answer_id_session_id_ex_fkey`: `FOREIGN KEY (retry_of_answer_id, session_id, exercise_id) REFERENCES learning.learning_practice_answers(id, session_id, exercise_id)`
- `learning_practice_answers_session_id_client_request_id_key`: `UNIQUE (session_id, client_request_id)`
- `learning_practice_answers_session_id_lesson_id_fkey`: `FOREIGN KEY (session_id, lesson_id) REFERENCES learning.learning_practice_sessions(id, lesson_id)`
- `learning_practice_answers_session_id_not_null`: `NOT NULL session_id`

Chỉ mục:

- `CREATE INDEX learning_practice_answer_history ON learning.learning_practice_answers USING btree (session_id, exercise_id, answered_at)`
- `CREATE UNIQUE INDEX learning_practice_answers_id_session_id_exercise_id_key ON learning.learning_practice_answers USING btree (id, session_id, exercise_id)`
- `CREATE UNIQUE INDEX learning_practice_answers_pkey ON learning.learning_practice_answers USING btree (id)`
- `CREATE UNIQUE INDEX learning_practice_answers_retry_of_answer_id_key ON learning.learning_practice_answers USING btree (retry_of_answer_id)`
- `CREATE UNIQUE INDEX learning_practice_answers_session_id_client_request_id_key ON learning.learning_practice_answers USING btree (session_id, client_request_id)`
- `CREATE UNIQUE INDEX learning_practice_first_answer ON learning.learning_practice_answers USING btree (session_id, exercise_id) WHERE (retry_of_answer_id IS NULL)`

## learning_practice_sessions

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| lesson_id | uuid | NO | — |
| content_version | integer | NO | — |
| client_request_id | uuid | NO | — |
| payload_hash | text | NO | — |
| exercise_ids | ARRAY | NO | — |
| status | text | NO | 'in_progress'::text |
| started_at | timestamp with time zone | NO | now() |
| completed_at | timestamp with time zone | YES | — |

Ràng buộc:

- `learning_practice_sessions_check`: `CHECK (((status = 'completed'::text) = (completed_at IS NOT NULL)))`
- `learning_practice_sessions_check1`: `CHECK (((completed_at IS NULL) OR (completed_at >= started_at)))`
- `learning_practice_sessions_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_practice_sessions_content_version_not_null`: `NOT NULL content_version`
- `learning_practice_sessions_course_id_not_null`: `NOT NULL course_id`
- `learning_practice_sessions_exercise_ids_check`: `CHECK ((cardinality(exercise_ids) > 0))`
- `learning_practice_sessions_exercise_ids_not_null`: `NOT NULL exercise_ids`
- `learning_practice_sessions_id_lesson_id_key`: `UNIQUE (id, lesson_id)`
- `learning_practice_sessions_id_not_null`: `NOT NULL id`
- `learning_practice_sessions_lesson_id_content_version_fkey`: `FOREIGN KEY (lesson_id, content_version) REFERENCES learning.learning_lessons(id, revision)`
- `learning_practice_sessions_lesson_id_course_id_fkey`: `FOREIGN KEY (lesson_id, course_id) REFERENCES learning.learning_lessons(id, course_id)`
- `learning_practice_sessions_lesson_id_not_null`: `NOT NULL lesson_id`
- `learning_practice_sessions_payload_hash_check`: `CHECK ((payload_hash ~ '^[a-f0-9]{64}$'::text))`
- `learning_practice_sessions_payload_hash_not_null`: `NOT NULL payload_hash`
- `learning_practice_sessions_pkey`: `PRIMARY KEY (id)`
- `learning_practice_sessions_started_at_not_null`: `NOT NULL started_at`
- `learning_practice_sessions_status_check`: `CHECK ((status = ANY (ARRAY['in_progress'::text, 'completed'::text, 'abandoned'::text])))`
- `learning_practice_sessions_status_not_null`: `NOT NULL status`
- `learning_practice_sessions_user_id_client_request_id_key`: `UNIQUE (user_id, client_request_id)`
- `learning_practice_sessions_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_practice_sessions_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_practice_one_open_lesson ON learning.learning_practice_sessions USING btree (user_id, lesson_id) WHERE (status = 'in_progress'::text)`
- `CREATE INDEX learning_practice_session_history ON learning.learning_practice_sessions USING btree (user_id, course_id, lesson_id, started_at DESC)`
- `CREATE UNIQUE INDEX learning_practice_sessions_id_lesson_id_key ON learning.learning_practice_sessions USING btree (id, lesson_id)`
- `CREATE UNIQUE INDEX learning_practice_sessions_pkey ON learning.learning_practice_sessions USING btree (id)`
- `CREATE UNIQUE INDEX learning_practice_sessions_user_id_client_request_id_key ON learning.learning_practice_sessions USING btree (user_id, client_request_id)`

## learning_pronunciation_attempts

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| task_id | uuid | NO | — |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| media_id | uuid | NO | — |
| media_purpose | text | NO | 'pronunciation'::text |
| client_request_id | uuid | NO | — |
| payload_hash | text | NO | — |
| status | text | NO | 'pending'::text |
| transcript | text | YES | — |
| word_feedback | jsonb | YES | — |
| metrics | jsonb | YES | — |
| evaluator_version | text | YES | — |
| retry_count | integer | NO | 0 |
| claim_until | timestamp with time zone | YES | — |
| next_attempt_at | timestamp with time zone | NO | now() |
| error_code | text | YES | — |
| created_at | timestamp with time zone | NO | now() |
| completed_at | timestamp with time zone | YES | — |

Ràng buộc:

- `learning_pronunciation_attemp_media_id_user_id_media_purpo_fkey`: `FOREIGN KEY (media_id, user_id, media_purpose) REFERENCES learning.learning_media_objects(id, owner_id, purpose)`
- `learning_pronunciation_attempts_check`: `CHECK (((status = 'completed'::text) OR (metrics IS NULL)))`
- `learning_pronunciation_attempts_check1`: `CHECK (((status <> 'completed'::text) OR ((completed_at IS NOT NULL) AND (evaluator_version IS NOT NULL) AND (metrics IS NOT NULL) AND (word_feedback IS NOT NULL))))`
- `learning_pronunciation_attempts_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_pronunciation_attempts_course_id_not_null`: `NOT NULL course_id`
- `learning_pronunciation_attempts_created_at_not_null`: `NOT NULL created_at`
- `learning_pronunciation_attempts_id_not_null`: `NOT NULL id`
- `learning_pronunciation_attempts_id_user_id_course_id_key`: `UNIQUE (id, user_id, course_id)`
- `learning_pronunciation_attempts_media_id_not_null`: `NOT NULL media_id`
- `learning_pronunciation_attempts_media_purpose_check`: `CHECK ((media_purpose = 'pronunciation'::text))`
- `learning_pronunciation_attempts_media_purpose_not_null`: `NOT NULL media_purpose`
- `learning_pronunciation_attempts_next_attempt_at_not_null`: `NOT NULL next_attempt_at`
- `learning_pronunciation_attempts_payload_hash_check`: `CHECK ((payload_hash ~ '^[a-f0-9]{64}$'::text))`
- `learning_pronunciation_attempts_payload_hash_not_null`: `NOT NULL payload_hash`
- `learning_pronunciation_attempts_pkey`: `PRIMARY KEY (id)`
- `learning_pronunciation_attempts_retry_count_check`: `CHECK (((retry_count >= 0) AND (retry_count <= 3)))`
- `learning_pronunciation_attempts_retry_count_not_null`: `NOT NULL retry_count`
- `learning_pronunciation_attempts_status_check`: `CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text])))`
- `learning_pronunciation_attempts_status_not_null`: `NOT NULL status`
- `learning_pronunciation_attempts_task_id_course_id_fkey`: `FOREIGN KEY (task_id, course_id) REFERENCES learning.learning_pronunciation_tasks(id, course_id)`
- `learning_pronunciation_attempts_task_id_not_null`: `NOT NULL task_id`
- `learning_pronunciation_attempts_user_id_client_request_id_key`: `UNIQUE (user_id, client_request_id)`
- `learning_pronunciation_attempts_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_pronunciation_attempts_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_pronunciation_attempts_id_user_id_course_id_key ON learning.learning_pronunciation_attempts USING btree (id, user_id, course_id)`
- `CREATE UNIQUE INDEX learning_pronunciation_attempts_pkey ON learning.learning_pronunciation_attempts USING btree (id)`
- `CREATE UNIQUE INDEX learning_pronunciation_attempts_user_id_client_request_id_key ON learning.learning_pronunciation_attempts USING btree (user_id, client_request_id)`
- `CREATE INDEX learning_pronunciation_history ON learning.learning_pronunciation_attempts USING btree (user_id, task_id, created_at DESC)`
- `CREATE INDEX learning_pronunciation_queue ON learning.learning_pronunciation_attempts USING btree (status, next_attempt_at)`

## learning_pronunciation_tasks

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| exercise_id | uuid | NO | — |
| course_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| reference_text | text | NO | — |
| sample_audio | text | NO | — |
| rubric_version | text | NO | — |
| import_id | uuid | NO | — |

Ràng buộc:

- `learning_pronunciation_tasks_course_id_not_null`: `NOT NULL course_id`
- `learning_pronunciation_tasks_exercise_id_course_id_fkey`: `FOREIGN KEY (exercise_id, course_id) REFERENCES learning.learning_exercises(id, course_id)`
- `learning_pronunciation_tasks_exercise_id_language_code_fkey`: `FOREIGN KEY (exercise_id, language_code) REFERENCES learning.learning_exercises(id, language_code)`
- `learning_pronunciation_tasks_exercise_id_not_null`: `NOT NULL exercise_id`
- `learning_pronunciation_tasks_id_course_id_key`: `UNIQUE (id, course_id)`
- `learning_pronunciation_tasks_id_not_null`: `NOT NULL id`
- `learning_pronunciation_tasks_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_pronunciation_tasks_import_id_not_null`: `NOT NULL import_id`
- `learning_pronunciation_tasks_language_code_not_null`: `NOT NULL language_code`
- `learning_pronunciation_tasks_pkey`: `PRIMARY KEY (id)`
- `learning_pronunciation_tasks_reference_text_not_null`: `NOT NULL reference_text`
- `learning_pronunciation_tasks_rubric_version_not_null`: `NOT NULL rubric_version`
- `learning_pronunciation_tasks_sample_audio_not_null`: `NOT NULL sample_audio`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_pronunciation_tasks_id_course_id_key ON learning.learning_pronunciation_tasks USING btree (id, course_id)`
- `CREATE UNIQUE INDEX learning_pronunciation_tasks_pkey ON learning.learning_pronunciation_tasks USING btree (id)`

## learning_radical_guides

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| guide_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| radical_number | smallint | NO | — |
| character | text | NO | — |
| symbol | text | NO | — |
| stroke_count | smallint | NO | — |
| variants | jsonb | NO | — |
| guidance | jsonb | NO | — |
| coordinate_system | jsonb | NO | — |
| strokes | jsonb | NO | — |

Ràng buộc:

- `learning_radical_guides_character_check`: `CHECK ((char_length("character") = 1))`
- `learning_radical_guides_character_key`: `UNIQUE ("character")`
- `learning_radical_guides_character_not_null`: `NOT NULL "character"`
- `learning_radical_guides_check`: `CHECK (((jsonb_typeof(strokes) = 'array'::text) AND (jsonb_array_length(strokes) = stroke_count)))`
- `learning_radical_guides_coordinate_system_check`: `CHECK ((jsonb_typeof(coordinate_system) = 'object'::text))`
- `learning_radical_guides_coordinate_system_not_null`: `NOT NULL coordinate_system`
- `learning_radical_guides_guidance_check`: `CHECK ((jsonb_typeof(guidance) = 'array'::text))`
- `learning_radical_guides_guidance_not_null`: `NOT NULL guidance`
- `learning_radical_guides_guide_id_not_null`: `NOT NULL guide_id`
- `learning_radical_guides_language_code_check`: `CHECK (((language_code)::text = 'zh'::text))`
- `learning_radical_guides_language_code_fkey`: `FOREIGN KEY (language_code) REFERENCES learning.learning_languages(code)`
- `learning_radical_guides_language_code_not_null`: `NOT NULL language_code`
- `learning_radical_guides_pkey`: `PRIMARY KEY (guide_id)`
- `learning_radical_guides_radical_number_check`: `CHECK (((radical_number >= 1) AND (radical_number <= 214)))`
- `learning_radical_guides_radical_number_key`: `UNIQUE (radical_number)`
- `learning_radical_guides_radical_number_not_null`: `NOT NULL radical_number`
- `learning_radical_guides_stroke_count_check`: `CHECK (((stroke_count >= 1) AND (stroke_count <= 30)))`
- `learning_radical_guides_stroke_count_not_null`: `NOT NULL stroke_count`
- `learning_radical_guides_strokes_not_null`: `NOT NULL strokes`
- `learning_radical_guides_symbol_check`: `CHECK ((char_length(symbol) = 1))`
- `learning_radical_guides_symbol_key`: `UNIQUE (symbol)`
- `learning_radical_guides_symbol_not_null`: `NOT NULL symbol`
- `learning_radical_guides_variants_check`: `CHECK ((jsonb_typeof(variants) = 'array'::text))`
- `learning_radical_guides_variants_not_null`: `NOT NULL variants`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_radical_guides_character_key ON learning.learning_radical_guides USING btree ("character")`
- `CREATE UNIQUE INDEX learning_radical_guides_pkey ON learning.learning_radical_guides USING btree (guide_id)`
- `CREATE UNIQUE INDEX learning_radical_guides_radical_number_key ON learning.learning_radical_guides USING btree (radical_number)`
- `CREATE UNIQUE INDEX learning_radical_guides_symbol_key ON learning.learning_radical_guides USING btree (symbol)`

## learning_requests

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| user_id | uuid | NO | — |
| scope | text | NO | — |
| client_request_id | uuid | NO | — |
| payload_hash | text | NO | — |
| response | jsonb | YES | — |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_requests_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_requests_created_at_not_null`: `NOT NULL created_at`
- `learning_requests_payload_hash_check`: `CHECK ((payload_hash ~ '^[a-f0-9]{64}$'::text))`
- `learning_requests_payload_hash_not_null`: `NOT NULL payload_hash`
- `learning_requests_pkey`: `PRIMARY KEY (user_id, scope, client_request_id)`
- `learning_requests_scope_not_null`: `NOT NULL scope`
- `learning_requests_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_requests_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_requests_pkey ON learning.learning_requests USING btree (user_id, scope, client_request_id)`

## learning_review_assignments

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| attempt_id | uuid | NO | — |
| assessment_id | uuid | NO | — |
| section_id | uuid | NO | — |
| course_id | uuid | NO | — |
| reviewer_id | uuid | NO | — |
| assigned_by | uuid | NO | — |
| status | text | NO | 'assigned'::text |
| assigned_at | timestamp with time zone | NO | now() |
| due_at | timestamp with time zone | NO | (now() + '72:00:00'::interval) |

Ràng buộc:

- `learning_review_assignments_assessment_id_not_null`: `NOT NULL assessment_id`
- `learning_review_assignments_assigned_at_not_null`: `NOT NULL assigned_at`
- `learning_review_assignments_assigned_by_fkey`: `FOREIGN KEY (assigned_by) REFERENCES learning.learning_users(id)`
- `learning_review_assignments_assigned_by_not_null`: `NOT NULL assigned_by`
- `learning_review_assignments_attempt_id_assessment_id_fkey`: `FOREIGN KEY (attempt_id, assessment_id) REFERENCES learning.learning_assessment_attempts(id, assessment_id)`
- `learning_review_assignments_attempt_id_not_null`: `NOT NULL attempt_id`
- `learning_review_assignments_course_id_not_null`: `NOT NULL course_id`
- `learning_review_assignments_due_at_not_null`: `NOT NULL due_at`
- `learning_review_assignments_id_attempt_id_reviewer_id_key`: `UNIQUE (id, attempt_id, reviewer_id)`
- `learning_review_assignments_id_not_null`: `NOT NULL id`
- `learning_review_assignments_pkey`: `PRIMARY KEY (id)`
- `learning_review_assignments_reviewer_id_fkey`: `FOREIGN KEY (reviewer_id) REFERENCES learning.learning_users(id)`
- `learning_review_assignments_reviewer_id_not_null`: `NOT NULL reviewer_id`
- `learning_review_assignments_section_id_assessment_id_cours_fkey`: `FOREIGN KEY (section_id, assessment_id, course_id) REFERENCES learning.learning_assessment_sections(id, assessment_id, course_id)`
- `learning_review_assignments_section_id_not_null`: `NOT NULL section_id`
- `learning_review_assignments_status_check`: `CHECK ((status = ANY (ARRAY['assigned'::text, 'completed'::text, 'revoked'::text])))`
- `learning_review_assignments_status_not_null`: `NOT NULL status`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_one_section_reviewer ON learning.learning_review_assignments USING btree (attempt_id, section_id) WHERE (status <> 'revoked'::text)`
- `CREATE UNIQUE INDEX learning_review_assignments_id_attempt_id_reviewer_id_key ON learning.learning_review_assignments USING btree (id, attempt_id, reviewer_id)`
- `CREATE UNIQUE INDEX learning_review_assignments_pkey ON learning.learning_review_assignments USING btree (id)`

## learning_review_cards

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| lexeme_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| ease_factor | numeric(3,2) | NO | 2.5 |
| interval_days | integer | NO | 0 |
| repetitions | integer | NO | 0 |
| wrong_count | integer | NO | 0 |
| correct_streak | integer | NO | 0 |
| due_at | timestamp with time zone | NO | now() |
| version | integer | NO | 1 |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_review_cards_correct_streak_check`: `CHECK ((correct_streak >= 0))`
- `learning_review_cards_correct_streak_not_null`: `NOT NULL correct_streak`
- `learning_review_cards_created_at_not_null`: `NOT NULL created_at`
- `learning_review_cards_due_at_not_null`: `NOT NULL due_at`
- `learning_review_cards_ease_factor_check`: `CHECK (((ease_factor >= 1.3) AND (ease_factor <= 3.0)))`
- `learning_review_cards_ease_factor_not_null`: `NOT NULL ease_factor`
- `learning_review_cards_id_not_null`: `NOT NULL id`
- `learning_review_cards_id_user_id_key`: `UNIQUE (id, user_id)`
- `learning_review_cards_interval_days_check`: `CHECK (((interval_days >= 0) AND (interval_days <= 365)))`
- `learning_review_cards_interval_days_not_null`: `NOT NULL interval_days`
- `learning_review_cards_language_code_not_null`: `NOT NULL language_code`
- `learning_review_cards_lexeme_id_language_code_fkey`: `FOREIGN KEY (lexeme_id, language_code) REFERENCES learning.learning_lexemes(id, language_code)`
- `learning_review_cards_lexeme_id_not_null`: `NOT NULL lexeme_id`
- `learning_review_cards_pkey`: `PRIMARY KEY (id)`
- `learning_review_cards_repetitions_check`: `CHECK ((repetitions >= 0))`
- `learning_review_cards_repetitions_not_null`: `NOT NULL repetitions`
- `learning_review_cards_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_review_cards_user_id_lexeme_id_key`: `UNIQUE (user_id, lexeme_id)`
- `learning_review_cards_user_id_not_null`: `NOT NULL user_id`
- `learning_review_cards_version_check`: `CHECK ((version > 0))`
- `learning_review_cards_version_not_null`: `NOT NULL version`
- `learning_review_cards_wrong_count_check`: `CHECK ((wrong_count >= 0))`
- `learning_review_cards_wrong_count_not_null`: `NOT NULL wrong_count`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_review_cards_id_user_id_key ON learning.learning_review_cards USING btree (id, user_id)`
- `CREATE UNIQUE INDEX learning_review_cards_pkey ON learning.learning_review_cards USING btree (id)`
- `CREATE UNIQUE INDEX learning_review_cards_user_id_lexeme_id_key ON learning.learning_review_cards USING btree (user_id, lexeme_id)`
- `CREATE INDEX learning_review_due ON learning.learning_review_cards USING btree (user_id, language_code, due_at, id)`

## learning_review_events

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| card_id | uuid | NO | — |
| user_id | uuid | NO | — |
| course_id | uuid | YES | — |
| client_request_id | uuid | NO | — |
| payload_hash | text | NO | — |
| card_version | integer | NO | — |
| quality | text | NO | — |
| result | jsonb | NO | — |
| reviewed_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_review_events_card_id_card_version_key`: `UNIQUE (card_id, card_version)`
- `learning_review_events_card_id_not_null`: `NOT NULL card_id`
- `learning_review_events_card_id_user_id_fkey`: `FOREIGN KEY (card_id, user_id) REFERENCES learning.learning_review_cards(id, user_id) ON DELETE CASCADE`
- `learning_review_events_card_version_check`: `CHECK ((card_version > 0))`
- `learning_review_events_card_version_not_null`: `NOT NULL card_version`
- `learning_review_events_client_request_id_not_null`: `NOT NULL client_request_id`
- `learning_review_events_id_not_null`: `NOT NULL id`
- `learning_review_events_payload_hash_check`: `CHECK ((payload_hash ~ '^[a-f0-9]{64}$'::text))`
- `learning_review_events_payload_hash_not_null`: `NOT NULL payload_hash`
- `learning_review_events_pkey`: `PRIMARY KEY (id)`
- `learning_review_events_quality_check`: `CHECK ((quality = ANY (ARRAY['again'::text, 'hard'::text, 'good'::text, 'easy'::text])))`
- `learning_review_events_quality_not_null`: `NOT NULL quality`
- `learning_review_events_result_check`: `CHECK ((jsonb_typeof(result) = 'object'::text))`
- `learning_review_events_result_not_null`: `NOT NULL result`
- `learning_review_events_reviewed_at_not_null`: `NOT NULL reviewed_at`
- `learning_review_events_user_id_client_request_id_key`: `UNIQUE (user_id, client_request_id)`
- `learning_review_events_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_review_events_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_review_events_card_id_card_version_key ON learning.learning_review_events USING btree (card_id, card_version)`
- `CREATE UNIQUE INDEX learning_review_events_pkey ON learning.learning_review_events USING btree (id)`
- `CREATE UNIQUE INDEX learning_review_events_user_id_client_request_id_key ON learning.learning_review_events USING btree (user_id, client_request_id)`
- `CREATE INDEX learning_review_history ON learning.learning_review_events USING btree (user_id, reviewed_at, card_id)`

## learning_rubric_scores

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| response_id | uuid | NO | — |
| attempt_id | uuid | NO | — |
| review_assignment_id | uuid | NO | — |
| reviewer_id | uuid | NO | — |
| rubric_id | uuid | NO | — |
| criteria | jsonb | NO | — |
| score | numeric(5,2) | NO | — |
| feedback | text | YES | — |
| version | integer | NO | — |
| change_reason | text | NO | — |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_rubric_scores_attempt_id_not_null`: `NOT NULL attempt_id`
- `learning_rubric_scores_change_reason_not_null`: `NOT NULL change_reason`
- `learning_rubric_scores_created_at_not_null`: `NOT NULL created_at`
- `learning_rubric_scores_criteria_check`: `CHECK (((jsonb_typeof(criteria) = 'array'::text) AND (jsonb_array_length(criteria) = 4)))`
- `learning_rubric_scores_criteria_not_null`: `NOT NULL criteria`
- `learning_rubric_scores_id_not_null`: `NOT NULL id`
- `learning_rubric_scores_pkey`: `PRIMARY KEY (id)`
- `learning_rubric_scores_response_id_attempt_id_fkey`: `FOREIGN KEY (response_id, attempt_id) REFERENCES learning.learning_assessment_responses(id, attempt_id)`
- `learning_rubric_scores_response_id_not_null`: `NOT NULL response_id`
- `learning_rubric_scores_response_id_version_key`: `UNIQUE (response_id, version)`
- `learning_rubric_scores_review_assignment_id_attempt_id_rev_fkey`: `FOREIGN KEY (review_assignment_id, attempt_id, reviewer_id) REFERENCES learning.learning_review_assignments(id, attempt_id, reviewer_id)`
- `learning_rubric_scores_review_assignment_id_not_null`: `NOT NULL review_assignment_id`
- `learning_rubric_scores_reviewer_id_not_null`: `NOT NULL reviewer_id`
- `learning_rubric_scores_rubric_id_fkey`: `FOREIGN KEY (rubric_id) REFERENCES learning.learning_rubrics(id)`
- `learning_rubric_scores_rubric_id_not_null`: `NOT NULL rubric_id`
- `learning_rubric_scores_score_check`: `CHECK (((score >= (0)::numeric) AND (score <= (100)::numeric)))`
- `learning_rubric_scores_score_not_null`: `NOT NULL score`
- `learning_rubric_scores_version_check`: `CHECK ((version > 0))`
- `learning_rubric_scores_version_not_null`: `NOT NULL version`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_rubric_scores_pkey ON learning.learning_rubric_scores USING btree (id)`
- `CREATE UNIQUE INDEX learning_rubric_scores_response_id_version_key ON learning.learning_rubric_scores USING btree (response_id, version)`

## learning_rubrics

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| stable_key | text | NO | — |
| version | integer | NO | — |
| skill | text | NO | — |
| criteria | jsonb | NO | — |
| import_id | uuid | NO | — |

Ràng buộc:

- `learning_rubrics_criteria_check`: `CHECK (((jsonb_typeof(criteria) = 'array'::text) AND (jsonb_array_length(criteria) = 4)))`
- `learning_rubrics_criteria_not_null`: `NOT NULL criteria`
- `learning_rubrics_id_not_null`: `NOT NULL id`
- `learning_rubrics_id_skill_key`: `UNIQUE (id, skill)`
- `learning_rubrics_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_rubrics_import_id_not_null`: `NOT NULL import_id`
- `learning_rubrics_pkey`: `PRIMARY KEY (id)`
- `learning_rubrics_skill_check`: `CHECK ((skill = ANY (ARRAY['speaking'::text, 'writing'::text])))`
- `learning_rubrics_skill_not_null`: `NOT NULL skill`
- `learning_rubrics_stable_key_not_null`: `NOT NULL stable_key`
- `learning_rubrics_stable_key_version_key`: `UNIQUE (stable_key, version)`
- `learning_rubrics_version_check`: `CHECK ((version > 0))`
- `learning_rubrics_version_not_null`: `NOT NULL version`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_rubrics_id_skill_key ON learning.learning_rubrics USING btree (id, skill)`
- `CREATE UNIQUE INDEX learning_rubrics_pkey ON learning.learning_rubrics USING btree (id)`
- `CREATE UNIQUE INDEX learning_rubrics_stable_key_version_key ON learning.learning_rubrics USING btree (stable_key, version)`

## learning_study_plans

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| goal | jsonb | NO | — |
| target_date | date | NO | — |
| timezone | text | NO | 'Asia/Ho_Chi_Minh'::text |
| assessment_cycle | text | NO | — |
| status | text | NO | 'draft'::text |
| version | integer | NO | 1 |
| created_at | timestamp with time zone | NO | now() |
| confirmed_at | timestamp with time zone | YES | — |
| availability | jsonb | NO | '[]'::jsonb |

Ràng buộc:

- `learning_study_plans_assessment_cycle_check`: `CHECK ((assessment_cycle = ANY (ARRAY['weekly'::text, 'monthly'::text, 'none'::text])))`
- `learning_study_plans_assessment_cycle_not_null`: `NOT NULL assessment_cycle`
- `learning_study_plans_availability_check`: `CHECK ((jsonb_typeof(availability) = 'array'::text))`
- `learning_study_plans_availability_not_null`: `NOT NULL availability`
- `learning_study_plans_check`: `CHECK (((status <> 'active'::text) OR (confirmed_at IS NOT NULL)))`
- `learning_study_plans_course_id_not_null`: `NOT NULL course_id`
- `learning_study_plans_created_at_not_null`: `NOT NULL created_at`
- `learning_study_plans_goal_check`: `CHECK ((jsonb_typeof(goal) = 'object'::text))`
- `learning_study_plans_goal_not_null`: `NOT NULL goal`
- `learning_study_plans_id_not_null`: `NOT NULL id`
- `learning_study_plans_id_user_id_course_id_key`: `UNIQUE (id, user_id, course_id)`
- `learning_study_plans_pkey`: `PRIMARY KEY (id)`
- `learning_study_plans_status_check`: `CHECK ((status = ANY (ARRAY['draft'::text, 'active'::text, 'paused'::text, 'completed'::text, 'cancelled'::text])))`
- `learning_study_plans_status_not_null`: `NOT NULL status`
- `learning_study_plans_target_date_not_null`: `NOT NULL target_date`
- `learning_study_plans_timezone_not_null`: `NOT NULL timezone`
- `learning_study_plans_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_study_plans_user_id_not_null`: `NOT NULL user_id`
- `learning_study_plans_version_check`: `CHECK ((version > 0))`
- `learning_study_plans_version_not_null`: `NOT NULL version`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_one_active_plan ON learning.learning_study_plans USING btree (user_id, course_id) WHERE (status = 'active'::text)`
- `CREATE INDEX learning_plans_by_course ON learning.learning_study_plans USING btree (user_id, course_id)`
- `CREATE UNIQUE INDEX learning_study_plans_id_user_id_course_id_key ON learning.learning_study_plans USING btree (id, user_id, course_id)`
- `CREATE UNIQUE INDEX learning_study_plans_pkey ON learning.learning_study_plans USING btree (id)`

## learning_study_sessions

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| user_id | uuid | NO | — |
| course_id | uuid | NO | — |
| resource_kind | text | NO | — |
| resource_id | uuid | YES | — |
| started_at | timestamp with time zone | NO | now() |
| last_heartbeat_at | timestamp with time zone | NO | now() |
| ended_at | timestamp with time zone | YES | — |
| active_seconds | integer | NO | 0 |

Ràng buộc:

- `learning_study_sessions_active_seconds_check`: `CHECK ((active_seconds >= 0))`
- `learning_study_sessions_active_seconds_not_null`: `NOT NULL active_seconds`
- `learning_study_sessions_check`: `CHECK ((last_heartbeat_at >= started_at))`
- `learning_study_sessions_check1`: `CHECK (((ended_at IS NULL) OR (ended_at >= last_heartbeat_at)))`
- `learning_study_sessions_check2`: `CHECK (((active_seconds)::numeric <= EXTRACT(epoch FROM (COALESCE(ended_at, last_heartbeat_at) - started_at))))`
- `learning_study_sessions_course_id_not_null`: `NOT NULL course_id`
- `learning_study_sessions_id_not_null`: `NOT NULL id`
- `learning_study_sessions_last_heartbeat_at_not_null`: `NOT NULL last_heartbeat_at`
- `learning_study_sessions_pkey`: `PRIMARY KEY (id)`
- `learning_study_sessions_resource_kind_check`: `CHECK ((resource_kind = ANY (ARRAY['lesson'::text, 'review'::text, 'pronunciation'::text, 'game'::text, 'assessment'::text, 'self_practice'::text])))`
- `learning_study_sessions_resource_kind_not_null`: `NOT NULL resource_kind`
- `learning_study_sessions_started_at_not_null`: `NOT NULL started_at`
- `learning_study_sessions_user_id_course_id_fkey`: `FOREIGN KEY (user_id, course_id) REFERENCES learning.learning_enrollments(user_id, course_id)`
- `learning_study_sessions_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_one_active_session ON learning.learning_study_sessions USING btree (user_id) WHERE (ended_at IS NULL)`
- `CREATE INDEX learning_session_analytics ON learning.learning_study_sessions USING btree (user_id, course_id, started_at)`
- `CREATE UNIQUE INDEX learning_study_sessions_pkey ON learning.learning_study_sessions USING btree (id)`

## learning_topic_lexemes

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| topic_id | uuid | NO | — |
| lexeme_id | uuid | NO | — |
| language_code | character varying(10) | NO | — |
| position | integer | NO | — |

Ràng buộc:

- `learning_topic_lexemes_language_code_not_null`: `NOT NULL language_code`
- `learning_topic_lexemes_lexeme_id_language_code_fkey`: `FOREIGN KEY (lexeme_id, language_code) REFERENCES learning.learning_lexemes(id, language_code)`
- `learning_topic_lexemes_lexeme_id_not_null`: `NOT NULL lexeme_id`
- `learning_topic_lexemes_pkey`: `PRIMARY KEY (topic_id, lexeme_id)`
- `learning_topic_lexemes_position_check`: `CHECK (("position" > 0))`
- `learning_topic_lexemes_position_not_null`: `NOT NULL "position"`
- `learning_topic_lexemes_topic_id_language_code_fkey`: `FOREIGN KEY (topic_id, language_code) REFERENCES learning.learning_topics(id, language_code)`
- `learning_topic_lexemes_topic_id_not_null`: `NOT NULL topic_id`
- `learning_topic_lexemes_topic_id_position_key`: `UNIQUE (topic_id, "position")`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_topic_lexemes_pkey ON learning.learning_topic_lexemes USING btree (topic_id, lexeme_id)`
- `CREATE UNIQUE INDEX learning_topic_lexemes_topic_id_position_key ON learning.learning_topic_lexemes USING btree (topic_id, "position")`

## learning_topics

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| language_code | character varying(10) | NO | — |
| slug | text | NO | — |
| title | text | NO | — |
| status | text | NO | 'draft'::text |
| import_id | uuid | NO | — |

Ràng buộc:

- `learning_topics_id_language_code_key`: `UNIQUE (id, language_code)`
- `learning_topics_id_not_null`: `NOT NULL id`
- `learning_topics_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_topics_import_id_not_null`: `NOT NULL import_id`
- `learning_topics_language_code_fkey`: `FOREIGN KEY (language_code) REFERENCES learning.learning_languages(code)`
- `learning_topics_language_code_not_null`: `NOT NULL language_code`
- `learning_topics_language_code_slug_key`: `UNIQUE (language_code, slug)`
- `learning_topics_pkey`: `PRIMARY KEY (id)`
- `learning_topics_slug_not_null`: `NOT NULL slug`
- `learning_topics_status_check`: `CHECK ((status = ANY (ARRAY['draft'::text, 'published'::text, 'archived'::text])))`
- `learning_topics_status_not_null`: `NOT NULL status`
- `learning_topics_title_not_null`: `NOT NULL title`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_topics_id_language_code_key ON learning.learning_topics USING btree (id, language_code)`
- `CREATE UNIQUE INDEX learning_topics_language_code_slug_key ON learning.learning_topics USING btree (language_code, slug)`
- `CREATE UNIQUE INDEX learning_topics_pkey ON learning.learning_topics USING btree (id)`

## learning_units

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| course_id | uuid | NO | — |
| title | text | NO | — |
| position | integer | NO | — |
| import_id | uuid | YES | — |

Ràng buộc:

- `learning_units_course_id_fkey`: `FOREIGN KEY (course_id) REFERENCES learning.learning_courses(id)`
- `learning_units_course_id_not_null`: `NOT NULL course_id`
- `learning_units_course_id_position_key`: `UNIQUE (course_id, "position")`
- `learning_units_id_course_id_key`: `UNIQUE (id, course_id)`
- `learning_units_id_not_null`: `NOT NULL id`
- `learning_units_import_id_fkey`: `FOREIGN KEY (import_id) REFERENCES learning.learning_content_imports(id)`
- `learning_units_pkey`: `PRIMARY KEY (id)`
- `learning_units_position_check`: `CHECK (("position" > 0))`
- `learning_units_position_not_null`: `NOT NULL "position"`
- `learning_units_title_not_null`: `NOT NULL title`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_units_course_id_position_key ON learning.learning_units USING btree (course_id, "position")`
- `CREATE UNIQUE INDEX learning_units_id_course_id_key ON learning.learning_units USING btree (id, course_id)`
- `CREATE UNIQUE INDEX learning_units_pkey ON learning.learning_units USING btree (id)`

## learning_user_identities

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| provider | text | NO | — |
| subject | text | NO | — |
| user_id | uuid | NO | — |
| created_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `learning_user_identities_created_at_not_null`: `NOT NULL created_at`
- `learning_user_identities_pkey`: `PRIMARY KEY (provider, subject)`
- `learning_user_identities_provider_not_null`: `NOT NULL provider`
- `learning_user_identities_subject_not_null`: `NOT NULL subject`
- `learning_user_identities_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_user_identities_user_id_not_null`: `NOT NULL user_id`
- `learning_user_identities_user_id_provider_key`: `UNIQUE (user_id, provider)`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_user_identities_pkey ON learning.learning_user_identities USING btree (provider, subject)`
- `CREATE UNIQUE INDEX learning_user_identities_user_id_provider_key ON learning.learning_user_identities USING btree (user_id, provider)`

## learning_user_roles

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| user_id | uuid | NO | — |
| role | text | NO | — |

Ràng buộc:

- `learning_user_roles_pkey`: `PRIMARY KEY (user_id, role)`
- `learning_user_roles_role_check`: `CHECK ((role = ANY (ARRAY['learner'::text, 'content_admin'::text, 'reviewer'::text])))`
- `learning_user_roles_role_not_null`: `NOT NULL role`
- `learning_user_roles_user_id_fkey`: `FOREIGN KEY (user_id) REFERENCES learning.learning_users(id)`
- `learning_user_roles_user_id_not_null`: `NOT NULL user_id`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_user_roles_pkey ON learning.learning_user_roles USING btree (user_id, role)`

## learning_users

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| id | uuid | NO | gen_random_uuid() |
| display_name | text | NO | — |
| ui_locale | character varying(10) | NO | 'vi'::character varying |
| explanation_locale | character varying(10) | NO | 'vi'::character varying |
| status | text | NO | 'active'::text |
| created_at | timestamp with time zone | NO | now() |
| updated_at | timestamp with time zone | NO | now() |
| notification_preferences | jsonb | NO | '{"version": 1, "quietEnd": "07:00:00", "timezone": "Asia/Ho_Chi_Minh", "quietStart": "22:00:00", "enabledTypes": ["study_reminder", "due_reminder", "overdue_reminder"]}'::jsonb |
| email | text | YES | — |
| preferred_language | character varying(10) | YES | — |
| timezone | text | NO | 'Asia/Ho_Chi_Minh'::text |

Ràng buộc:

- `learning_users_created_at_not_null`: `NOT NULL created_at`
- `learning_users_display_name_check`: `CHECK (((length(btrim(display_name)) >= 1) AND (length(btrim(display_name)) <= 100)))`
- `learning_users_display_name_not_null`: `NOT NULL display_name`
- `learning_users_explanation_locale_not_null`: `NOT NULL explanation_locale`
- `learning_users_id_not_null`: `NOT NULL id`
- `learning_users_notification_preferences_check`: `CHECK ((jsonb_typeof(notification_preferences) = 'object'::text))`
- `learning_users_notification_preferences_not_null`: `NOT NULL notification_preferences`
- `learning_users_pkey`: `PRIMARY KEY (id)`
- `learning_users_preferred_language_check`: `CHECK (((preferred_language)::text = ANY ((ARRAY['en'::character varying, 'zh'::character varying])::text[])))`
- `learning_users_status_check`: `CHECK ((status = ANY (ARRAY['active'::text, 'suspended'::text, 'deleted'::text])))`
- `learning_users_status_not_null`: `NOT NULL status`
- `learning_users_timezone_check`: `CHECK (((length(timezone) >= 1) AND (length(timezone) <= 100)))`
- `learning_users_timezone_not_null`: `NOT NULL timezone`
- `learning_users_ui_locale_not_null`: `NOT NULL ui_locale`
- `learning_users_updated_at_not_null`: `NOT NULL updated_at`

Chỉ mục:

- `CREATE UNIQUE INDEX learning_users_email_unique ON learning.learning_users USING btree (lower(email)) WHERE (email IS NOT NULL)`
- `CREATE UNIQUE INDEX learning_users_pkey ON learning.learning_users USING btree (id)`

## schema_migrations

| Cột | Kiểu PostgreSQL | NULL | Mặc định |
|---|---|---|---|
| name | text | NO | — |
| checksum | text | NO | — |
| applied_at | timestamp with time zone | NO | now() |

Ràng buộc:

- `schema_migrations_applied_at_not_null`: `NOT NULL applied_at`
- `schema_migrations_checksum_not_null`: `NOT NULL checksum`
- `schema_migrations_name_not_null`: `NOT NULL name`
- `schema_migrations_pkey`: `PRIMARY KEY (name)`

Chỉ mục:

- `CREATE UNIQUE INDEX schema_migrations_pkey ON learning.schema_migrations USING btree (name)`

