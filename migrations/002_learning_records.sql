SET LOCAL search_path = learning, pg_catalog;

CREATE TABLE learning_enrollments (
  user_id uuid NOT NULL REFERENCES learning_users(id),
  course_id uuid NOT NULL REFERENCES learning_courses(id),
  joined_at timestamptz NOT NULL DEFAULT now(),
  daily_goal_minutes integer NOT NULL DEFAULT 15 CHECK (daily_goal_minutes BETWEEN 5 AND 120),
  last_lesson_id uuid,
  PRIMARY KEY (user_id, course_id),
  FOREIGN KEY (last_lesson_id, course_id) REFERENCES learning_lessons(id, course_id)
);
-- Request scope distinguishes start/submit/review/etc. Hash canonical validated payload, not raw JSON bytes.
CREATE TABLE learning_requests (
  user_id uuid NOT NULL REFERENCES learning_users(id),
  scope text NOT NULL,
  client_request_id uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, scope, client_request_id)
);
CREATE TABLE learning_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  lesson_id uuid NOT NULL,
  content_version integer NOT NULL,
  kind text NOT NULL DEFAULT 'lesson' CHECK (kind IN ('lesson','grammar')),
  client_request_id uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  answers jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'array'),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  correct_items integer NOT NULL CHECK (correct_items >= 0),
  total_items integer NOT NULL CHECK (total_items > 0),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES learning_lessons(id, course_id),
  FOREIGN KEY (lesson_id, content_version) REFERENCES learning_lessons(id, revision),
  UNIQUE (user_id, client_request_id), UNIQUE (id, user_id, course_id),
  CHECK (correct_items <= total_items)
);
CREATE INDEX learning_attempt_history ON learning_attempts(user_id, lesson_id, submitted_at DESC);
CREATE TABLE learning_lesson_progress (
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  lesson_id uuid NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  best_correct integer NOT NULL DEFAULT 0 CHECK (best_correct >= 0),
  total_items integer NOT NULL DEFAULT 0 CHECK (total_items >= 0),
  self_practiced_at timestamptz,
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, lesson_id),
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES learning_lessons(id, course_id),
  CHECK (best_correct <= total_items)
);
CREATE TABLE learning_review_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES learning_users(id),
  lexeme_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  ease_factor numeric(3,2) NOT NULL DEFAULT 2.5 CHECK (ease_factor BETWEEN 1.3 AND 3.0),
  interval_days integer NOT NULL DEFAULT 0 CHECK (interval_days BETWEEN 0 AND 365),
  repetitions integer NOT NULL DEFAULT 0 CHECK (repetitions >= 0),
  wrong_count integer NOT NULL DEFAULT 0 CHECK (wrong_count >= 0),
  correct_streak integer NOT NULL DEFAULT 0 CHECK (correct_streak >= 0),
  due_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (lexeme_id, language_code) REFERENCES learning_lexemes(id, language_code),
  UNIQUE (user_id, lexeme_id), UNIQUE (id, user_id)
);
CREATE INDEX learning_review_due ON learning_review_cards(user_id, language_code, due_at, id);
CREATE TABLE learning_review_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id uuid NOT NULL,
  user_id uuid NOT NULL,
  course_id uuid,
  client_request_id uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  card_version integer NOT NULL CHECK (card_version > 0),
  quality text NOT NULL CHECK (quality IN ('again','hard','good','easy')),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (card_id, user_id) REFERENCES learning_review_cards(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  UNIQUE (user_id, client_request_id), UNIQUE (card_id, card_version)
);
CREATE INDEX learning_review_history ON learning_review_events(user_id, reviewed_at, card_id);
CREATE TABLE learning_media_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES learning_users(id),
  purpose text NOT NULL CHECK (purpose IN ('pronunciation','assessment')),
  storage_key text NOT NULL UNIQUE,
  content_type text NOT NULL CHECK (content_type IN ('audio/mp4','audio/aac')),
  size_bytes bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  duration_ms integer CHECK (duration_ms BETWEEN 1 AND 300000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','rejected','deleted')),
  consented_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  deleted_at timestamptz,
  UNIQUE (id, owner_id, purpose),
  CHECK (expires_at > created_at),
  CHECK (purpose <> 'pronunciation' OR expires_at <= created_at + interval '24 hours'),
  CHECK (status <> 'ready' OR duration_ms IS NOT NULL),
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);
CREATE INDEX learning_media_cleanup ON learning_media_objects(expires_at) WHERE status <> 'deleted';
CREATE TABLE learning_pronunciation_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exercise_id uuid NOT NULL,
  course_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  reference_text text NOT NULL,
  sample_audio text NOT NULL,
  rubric_version text NOT NULL,
  import_id uuid NOT NULL REFERENCES learning_content_imports(id),
  FOREIGN KEY (exercise_id, course_id) REFERENCES learning_exercises(id, course_id),
  FOREIGN KEY (exercise_id, language_code) REFERENCES learning_exercises(id, language_code),
  UNIQUE (id, course_id)
);
CREATE TABLE learning_pronunciation_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL,
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  media_id uuid NOT NULL,
  media_purpose text NOT NULL DEFAULT 'pronunciation' CHECK (media_purpose = 'pronunciation'),
  client_request_id uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed')),
  transcript text,
  word_feedback jsonb,
  metrics jsonb,
  evaluator_version text,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 3),
  claim_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (task_id, course_id) REFERENCES learning_pronunciation_tasks(id, course_id),
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  FOREIGN KEY (media_id, user_id, media_purpose) REFERENCES learning_media_objects(id, owner_id, purpose),
  UNIQUE (user_id, client_request_id), UNIQUE (id, user_id, course_id),
  CHECK (status = 'completed' OR metrics IS NULL),
  CHECK (status <> 'completed' OR (completed_at IS NOT NULL AND evaluator_version IS NOT NULL AND metrics IS NOT NULL AND word_feedback IS NOT NULL))
);
CREATE INDEX learning_pronunciation_queue ON learning_pronunciation_attempts(status, next_attempt_at);
CREATE INDEX learning_pronunciation_history ON learning_pronunciation_attempts(user_id, task_id, created_at DESC);

-- Optional capability already present in backend modules; not essay Writing.
CREATE TABLE learning_characters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language_code varchar(10) NOT NULL DEFAULT 'zh' REFERENCES learning_languages(code) CHECK (language_code = 'zh'),
  character text NOT NULL UNIQUE CHECK (char_length(character) = 1),
  stroke_data jsonb NOT NULL CHECK (jsonb_typeof(stroke_data) = 'object'),
  import_id uuid NOT NULL REFERENCES learning_content_imports(id),
  UNIQUE (id, language_code)
);
CREATE TABLE learning_lexeme_characters (
  lexeme_id uuid NOT NULL,
  character_id uuid NOT NULL,
  language_code varchar(10) NOT NULL DEFAULT 'zh' CHECK (language_code = 'zh'),
  position integer NOT NULL CHECK (position > 0),
  PRIMARY KEY (lexeme_id, position),
  FOREIGN KEY (lexeme_id, language_code) REFERENCES learning_lexemes(id, language_code),
  FOREIGN KEY (character_id, language_code) REFERENCES learning_characters(id, language_code)
);
CREATE TABLE learning_handwriting_practices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  exercise_id uuid NOT NULL,
  character_id uuid NOT NULL,
  language_code varchar(10) NOT NULL DEFAULT 'zh' CHECK (language_code = 'zh'),
  client_request_id uuid NOT NULL,
  practiced_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  FOREIGN KEY (exercise_id, course_id) REFERENCES learning_exercises(id, course_id),
  FOREIGN KEY (exercise_id, language_code) REFERENCES learning_exercises(id, language_code),
  FOREIGN KEY (character_id, language_code) REFERENCES learning_characters(id, language_code),
  UNIQUE (user_id, client_request_id)
);
