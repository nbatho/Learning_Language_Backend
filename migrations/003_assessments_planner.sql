SET LOCAL search_path = learning, pg_catalog;

CREATE TABLE learning_study_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  goal jsonb NOT NULL CHECK (jsonb_typeof(goal) = 'object'),
  target_date date NOT NULL,
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  assessment_cycle text NOT NULL CHECK (assessment_cycle IN ('weekly','monthly','none')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','completed','cancelled')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  UNIQUE (id, user_id, course_id),
  CHECK (status <> 'active' OR confirmed_at IS NOT NULL)
);
CREATE UNIQUE INDEX learning_one_active_plan ON learning_study_plans(user_id, course_id) WHERE status = 'active';
CREATE TABLE learning_plan_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES learning_study_plans(id),
  weekday smallint NOT NULL CHECK (weekday BETWEEN 1 AND 7),
  start_time time NOT NULL,
  end_time time NOT NULL,
  CHECK (start_time < end_time),
  UNIQUE (plan_id, weekday, start_time)
);
CREATE TABLE learning_rubrics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stable_key text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  skill text NOT NULL CHECK (skill IN ('speaking','writing')),
  criteria jsonb NOT NULL CHECK (jsonb_typeof(criteria) = 'array' AND jsonb_array_length(criteria) = 4),
  import_id uuid NOT NULL REFERENCES learning_content_imports(id),
  UNIQUE (stable_key, version), UNIQUE (id, skill)
);
CREATE TABLE learning_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES learning_courses(id),
  unit_id uuid,
  stable_key text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  kind text NOT NULL CHECK (kind IN ('periodic','module_final')),
  blueprint_key text NOT NULL,
  blueprint_version integer NOT NULL CHECK (blueprint_version > 0),
  blueprint jsonb NOT NULL CHECK (jsonb_typeof(blueprint) = 'object'),
  title text NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes BETWEEN 1 AND 180),
  pass_total numeric(5,2) NOT NULL DEFAULT 60 CHECK (pass_total BETWEEN 0 AND 100),
  pass_each_skill numeric(5,2) NOT NULL DEFAULT 40 CHECK (pass_each_skill BETWEEN 0 AND 100),
  listening_policy jsonb NOT NULL DEFAULT '{"maxPlays":2,"transcript":"after_submit"}',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  published_at timestamptz,
  import_id uuid NOT NULL REFERENCES learning_content_imports(id),
  FOREIGN KEY (unit_id, course_id) REFERENCES learning_units(id, course_id),
  UNIQUE (course_id, stable_key, revision), UNIQUE (id, course_id),
  CHECK ((kind = 'module_final') = (unit_id IS NOT NULL)),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE TABLE learning_assessment_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id uuid NOT NULL,
  course_id uuid NOT NULL,
  skill text NOT NULL CHECK (skill IN ('listening','reading','writing','speaking','grammar','vocabulary')),
  rubric_id uuid,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  position integer NOT NULL CHECK (position > 0),
  FOREIGN KEY (assessment_id, course_id) REFERENCES learning_assessments(id, course_id),
  FOREIGN KEY (rubric_id, skill) REFERENCES learning_rubrics(id, skill),
  UNIQUE (assessment_id, skill), UNIQUE (assessment_id, position), UNIQUE (id, assessment_id, course_id),
  CHECK ((skill IN ('writing','speaking')) = (rubric_id IS NOT NULL))
);
CREATE TABLE learning_assessment_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  section_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  course_id uuid NOT NULL,
  exercise_id uuid NOT NULL,
  points numeric(8,2) NOT NULL CHECK (points > 0),
  position integer NOT NULL CHECK (position > 0),
  FOREIGN KEY (section_id, assessment_id, course_id) REFERENCES learning_assessment_sections(id, assessment_id, course_id),
  FOREIGN KEY (exercise_id, course_id) REFERENCES learning_exercises(id, course_id),
  UNIQUE (section_id, position), UNIQUE (assessment_id, exercise_id),
  UNIQUE (id, assessment_id), UNIQUE (id, section_id, assessment_id)
);
CREATE TABLE learning_plan_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL,
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('lesson','review','assessment','pronunciation')),
  lesson_id uuid,
  assessment_id uuid,
  pronunciation_task_id uuid,
  scheduled_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  estimated_minutes integer NOT NULL CHECK (estimated_minutes BETWEEN 1 AND 180),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','missed','skipped','cancelled')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  schedule_version integer NOT NULL DEFAULT 1 CHECK (schedule_version > 0),
  completed_at timestamptz,
  FOREIGN KEY (plan_id, user_id, course_id) REFERENCES learning_study_plans(id, user_id, course_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES learning_lessons(id, course_id),
  FOREIGN KEY (assessment_id, course_id) REFERENCES learning_assessments(id, course_id),
  FOREIGN KEY (pronunciation_task_id, course_id) REFERENCES learning_pronunciation_tasks(id, course_id),
  UNIQUE (id, user_id), UNIQUE (id, user_id, course_id, assessment_id),
  CHECK (due_at >= scheduled_at + estimated_minutes * interval '1 minute'),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK (
    (kind = 'lesson' AND lesson_id IS NOT NULL AND assessment_id IS NULL AND pronunciation_task_id IS NULL) OR
    (kind = 'assessment' AND assessment_id IS NOT NULL AND lesson_id IS NULL AND pronunciation_task_id IS NULL) OR
    (kind = 'pronunciation' AND pronunciation_task_id IS NOT NULL AND lesson_id IS NULL AND assessment_id IS NULL) OR
    (kind = 'review' AND num_nonnulls(lesson_id, assessment_id, pronunciation_task_id) = 0)
  )
);
CREATE INDEX learning_task_calendar ON learning_plan_tasks(user_id, status, scheduled_at);
CREATE INDEX learning_tasks_by_plan ON learning_plan_tasks(plan_id, due_at);
CREATE TABLE learning_assessment_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assessment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  plan_task_id uuid UNIQUE,
  occurrence_key text NOT NULL,
  opens_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','cancelled','completed')),
  FOREIGN KEY (assessment_id, course_id) REFERENCES learning_assessments(id, course_id),
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  FOREIGN KEY (plan_task_id, user_id, course_id, assessment_id) REFERENCES learning_plan_tasks(id, user_id, course_id, assessment_id),
  UNIQUE (user_id, course_id, occurrence_key), UNIQUE (id, user_id, assessment_id, course_id),
  CHECK (due_at > opens_at)
);
CREATE INDEX learning_assignment_due ON learning_assessment_assignments(user_id, status, due_at);
CREATE TABLE learning_assessment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  course_id uuid NOT NULL,
  attempt_no integer NOT NULL CHECK (attempt_no > 0),
  client_request_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','pending_review','graded','expired','cancelled')),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  submitted_at timestamptz,
  final_graded_at timestamptz,
  total_score numeric(5,2) CHECK (total_score BETWEEN 0 AND 100),
  passed boolean,
  result_version integer NOT NULL DEFAULT 1 CHECK (result_version > 0),
  purge_after timestamptz,
  purged_at timestamptz,
  FOREIGN KEY (assignment_id, user_id, assessment_id, course_id) REFERENCES learning_assessment_assignments(id, user_id, assessment_id, course_id),
  UNIQUE (assignment_id, attempt_no), UNIQUE (user_id, client_request_id),
  UNIQUE (id, user_id), UNIQUE (id, assessment_id), UNIQUE (id, user_id, course_id),
  CHECK (expires_at > started_at),
  CHECK (submitted_at IS NULL OR submitted_at >= started_at),
  CHECK ((status = 'graded' AND total_score IS NOT NULL AND passed IS NOT NULL AND final_graded_at IS NOT NULL AND purge_after IS NOT NULL)
    OR (status <> 'graded' AND total_score IS NULL AND passed IS NULL)),
  CHECK (status NOT IN ('pending_review','graded') OR submitted_at IS NOT NULL),
  CHECK (purge_after IS NULL OR (final_graded_at IS NOT NULL AND purge_after = final_graded_at + interval '90 days'))
);
CREATE UNIQUE INDEX learning_one_unfinished_assessment ON learning_assessment_attempts(assignment_id) WHERE status IN ('in_progress','pending_review');
CREATE TABLE learning_assessment_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  item_id uuid NOT NULL,
  answer jsonb,
  media_id uuid,
  media_purpose text NOT NULL DEFAULT 'assessment' CHECK (media_purpose = 'assessment'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  objective_points numeric(8,2) CHECK (objective_points >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  purged_at timestamptz,
  FOREIGN KEY (attempt_id, assessment_id) REFERENCES learning_assessment_attempts(id, assessment_id),
  FOREIGN KEY (attempt_id, user_id) REFERENCES learning_assessment_attempts(id, user_id),
  FOREIGN KEY (item_id, assessment_id) REFERENCES learning_assessment_items(id, assessment_id),
  FOREIGN KEY (media_id, user_id, media_purpose) REFERENCES learning_media_objects(id, owner_id, purpose),
  UNIQUE (attempt_id, item_id), UNIQUE (id, attempt_id),
  CHECK (purged_at IS NULL OR (answer IS NULL AND media_id IS NULL))
);
CREATE TABLE learning_review_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  section_id uuid NOT NULL,
  course_id uuid NOT NULL,
  reviewer_id uuid NOT NULL REFERENCES learning_users(id),
  assigned_by uuid NOT NULL REFERENCES learning_users(id),
  status text NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','completed','revoked')),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL DEFAULT (now() + interval '72 hours'),
  FOREIGN KEY (attempt_id, assessment_id) REFERENCES learning_assessment_attempts(id, assessment_id),
  FOREIGN KEY (section_id, assessment_id, course_id) REFERENCES learning_assessment_sections(id, assessment_id, course_id),
  UNIQUE (id, attempt_id, reviewer_id)
);
CREATE UNIQUE INDEX learning_one_section_reviewer ON learning_review_assignments(attempt_id, section_id) WHERE status <> 'revoked';
CREATE TABLE learning_rubric_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  response_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  review_assignment_id uuid NOT NULL,
  reviewer_id uuid NOT NULL,
  rubric_id uuid NOT NULL REFERENCES learning_rubrics(id),
  criteria jsonb NOT NULL CHECK (jsonb_typeof(criteria) = 'array' AND jsonb_array_length(criteria) = 4),
  score numeric(5,2) NOT NULL CHECK (score BETWEEN 0 AND 100),
  feedback text,
  version integer NOT NULL CHECK (version > 0),
  change_reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (response_id, attempt_id) REFERENCES learning_assessment_responses(id, attempt_id),
  FOREIGN KEY (review_assignment_id, attempt_id, reviewer_id) REFERENCES learning_review_assignments(id, attempt_id, reviewer_id),
  UNIQUE (response_id, version)
);
CREATE TABLE learning_assessment_section_results (
  attempt_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  section_id uuid NOT NULL,
  course_id uuid NOT NULL,
  score numeric(5,2) CHECK (score BETWEEN 0 AND 100),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','graded')),
  result_version integer NOT NULL DEFAULT 1 CHECK (result_version > 0),
  PRIMARY KEY (attempt_id, section_id),
  FOREIGN KEY (attempt_id, assessment_id) REFERENCES learning_assessment_attempts(id, assessment_id),
  FOREIGN KEY (section_id, assessment_id, course_id) REFERENCES learning_assessment_sections(id, assessment_id, course_id),
  CHECK ((status = 'graded') = (score IS NOT NULL))
);
CREATE TABLE learning_assessment_review_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL,
  user_id uuid NOT NULL,
  reason text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','resolved')),
  client_request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  FOREIGN KEY (attempt_id, user_id) REFERENCES learning_assessment_attempts(id, user_id),
  UNIQUE (user_id, client_request_id)
);
CREATE UNIQUE INDEX learning_one_open_appeal ON learning_assessment_review_requests(attempt_id) WHERE status IN ('pending','accepted');

CREATE TABLE learning_game_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  topic_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('matching','quick_quiz')),
  client_request_id uuid NOT NULL,
  question_snapshot jsonb NOT NULL CHECK (jsonb_typeof(question_snapshot) = 'array'),
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','completed','expired')),
  score integer CHECK (score BETWEEN 0 AND 100),
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  FOREIGN KEY (course_id, language_code) REFERENCES learning_courses(id, language_code),
  FOREIGN KEY (topic_id, language_code) REFERENCES learning_topics(id, language_code),
  UNIQUE (user_id, client_request_id), UNIQUE (id, user_id, course_id),
  CHECK (expires_at > started_at),
  CHECK (status <> 'in_progress' OR (score IS NULL AND finished_at IS NULL)),
  CHECK (status = 'in_progress' OR (score IS NOT NULL AND finished_at IS NOT NULL))
);
CREATE TABLE learning_game_answers (
  session_id uuid NOT NULL REFERENCES learning_game_sessions(id),
  question_id text NOT NULL,
  selected_id text NOT NULL,
  correct boolean NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, question_id)
);
CREATE TABLE learning_study_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  resource_kind text NOT NULL CHECK (resource_kind IN ('lesson','review','pronunciation','game','assessment','self_practice')),
  resource_id uuid,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  active_seconds integer NOT NULL DEFAULT 0 CHECK (active_seconds >= 0),
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  CHECK (last_heartbeat_at >= started_at),
  CHECK (ended_at IS NULL OR ended_at >= last_heartbeat_at),
  CHECK (active_seconds <= extract(epoch FROM (coalesce(ended_at, last_heartbeat_at) - started_at)))
);
CREATE UNIQUE INDEX learning_one_active_session ON learning_study_sessions(user_id) WHERE ended_at IS NULL;
CREATE INDEX learning_session_analytics ON learning_study_sessions(user_id, course_id, started_at);
CREATE TABLE learning_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  lesson_id uuid,
  exercise_id uuid,
  kind text NOT NULL CHECK (kind IN ('objective','self_practice','review','pronunciation','game','assessment')),
  source_id uuid NOT NULL,
  client_request_id uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES learning_lessons(id, course_id),
  FOREIGN KEY (exercise_id, lesson_id) REFERENCES learning_exercises(id, lesson_id),
  CHECK (exercise_id IS NULL OR lesson_id IS NOT NULL),
  UNIQUE (user_id, client_request_id), UNIQUE (user_id, kind, source_id)
);
COMMENT ON TABLE learning_activities IS 'Server-written event index, not the source of truth for grades. source_id and session resource_id are validated by service.';
CREATE INDEX learning_activity_analytics ON learning_activities(user_id, course_id, occurred_at, kind);
