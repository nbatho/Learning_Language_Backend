-- Private application schema; accessed through Express, not the Supabase Data API.
CREATE SCHEMA IF NOT EXISTS learning;
REVOKE ALL ON SCHEMA learning FROM PUBLIC;
SET LOCAL search_path = learning, pg_catalog;

CREATE TABLE learning_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 100),
  ui_locale varchar(10) NOT NULL DEFAULT 'vi',
  explanation_locale varchar(10) NOT NULL DEFAULT 'vi',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE learning_users IS 'Application profile only. Credentials, OTP and refresh sessions belong to the selected identity provider.';

CREATE TABLE learning_user_identities (
  provider text NOT NULL,
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES learning_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject),
  UNIQUE (user_id, provider)
);
CREATE TABLE learning_user_roles (
  user_id uuid NOT NULL REFERENCES learning_users(id),
  role text NOT NULL CHECK (role IN ('learner','content_admin','reviewer')),
  PRIMARY KEY (user_id, role)
);

CREATE TABLE learning_languages (
  code varchar(10) PRIMARY KEY,
  name text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  capabilities jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(capabilities) = 'object')
);
CREATE TABLE learning_features (
  code text PRIMARY KEY,
  name text NOT NULL
);
CREATE TABLE learning_language_features (
  language_code varchar(10) NOT NULL REFERENCES learning_languages(code),
  feature_code text NOT NULL REFERENCES learning_features(code),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (language_code, feature_code)
);
CREATE TABLE learning_curriculum_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language_code varchar(10) NOT NULL REFERENCES learning_languages(code),
  framework_code text NOT NULL CHECK (framework_code IN ('hsk','ielts_academic','supplementary')),
  edition text NOT NULL,
  source_url text NOT NULL,
  retrieved_on date NOT NULL,
  source_hash text NOT NULL CHECK (source_hash ~ '^[a-f0-9]{64}$'),
  UNIQUE (language_code, framework_code, edition),
  UNIQUE (id, language_code)
);
CREATE TABLE learning_content_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  manifest_key text NOT NULL,
  manifest_hash text NOT NULL CHECK (manifest_hash ~ '^[a-f0-9]{64}$'),
  source_references jsonb NOT NULL CHECK (jsonb_typeof(source_references) = 'array'),
  authored_by uuid NOT NULL REFERENCES learning_users(id),
  reviewed_by uuid REFERENCES learning_users(id),
  reviewed_at timestamptz,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','validated','approved','rejected')),
  validation_report jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (manifest_key, manifest_hash),
  CHECK (reviewed_by IS NULL OR reviewed_by <> authored_by),
  CHECK (status <> 'approved' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
);
CREATE TABLE learning_courses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  curriculum_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  level_label text,
  target_band numeric(2,1) CHECK (target_band BETWEEN 0 AND 9 AND mod(target_band * 10, 5) = 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  import_id uuid REFERENCES learning_content_imports(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (curriculum_id, language_code) REFERENCES learning_curriculum_versions(id, language_code),
  UNIQUE (id, language_code),
  CHECK (level_label IS NULL OR target_band IS NULL)
);
CREATE TABLE learning_course_features (
  course_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  feature_code text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (course_id, feature_code),
  FOREIGN KEY (course_id, language_code) REFERENCES learning_courses(id, language_code),
  FOREIGN KEY (language_code, feature_code) REFERENCES learning_language_features(language_code, feature_code)
);
CREATE TABLE learning_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES learning_courses(id),
  title text NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  UNIQUE (course_id, position),
  UNIQUE (id, course_id)
);
CREATE TABLE learning_lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  unit_id uuid NOT NULL,
  course_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  stable_key text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  supersedes_id uuid REFERENCES learning_lessons(id),
  title text NOT NULL,
  skill text NOT NULL CHECK (skill IN ('listening','reading','writing','speaking','vocabulary','grammar','mixed','handwriting')),
  purpose text NOT NULL DEFAULT 'lesson' CHECK (purpose IN ('lesson','supplementary','assessment_bank')),
  content jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(content) = 'object'),
  position integer NOT NULL CHECK (position > 0),
  estimated_minutes integer NOT NULL CHECK (estimated_minutes BETWEEN 1 AND 180),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  import_id uuid NOT NULL REFERENCES learning_content_imports(id),
  published_at timestamptz,
  FOREIGN KEY (unit_id, course_id) REFERENCES learning_units(id, course_id),
  FOREIGN KEY (course_id, language_code) REFERENCES learning_courses(id, language_code),
  UNIQUE (course_id, stable_key, revision),
  UNIQUE (id, course_id), UNIQUE (id, language_code), UNIQUE (id, revision),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
);
CREATE UNIQUE INDEX learning_lesson_live_slot ON learning_lessons(unit_id, position) WHERE status = 'published';
CREATE INDEX learning_lesson_listing ON learning_lessons(course_id, status, purpose, unit_id, position);
CREATE TABLE learning_lesson_prerequisites (
  lesson_id uuid NOT NULL,
  prerequisite_id uuid NOT NULL,
  course_id uuid NOT NULL,
  PRIMARY KEY (lesson_id, prerequisite_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES learning_lessons(id, course_id),
  FOREIGN KEY (prerequisite_id, course_id) REFERENCES learning_lessons(id, course_id),
  CHECK (lesson_id <> prerequisite_id)
);
CREATE TABLE learning_stimuli (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id uuid NOT NULL REFERENCES learning_lessons(id),
  type text NOT NULL CHECK (type IN ('text','audio','image')),
  genre text NOT NULL DEFAULT 'other' CHECK (genre IN ('dialogue','news','other')),
  text text,
  media_path text,
  transcript text,
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  UNIQUE (id, lesson_id),
  CHECK ((type = 'text' AND text IS NOT NULL) OR (type IN ('audio','image') AND media_path IS NOT NULL))
);
CREATE TABLE learning_exercises (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lesson_id uuid NOT NULL,
  course_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  stimulus_id uuid,
  type text NOT NULL CHECK (type IN ('multiple_choice','matching','ordering','short_answer','true_false_not_given','writing','speaking','handwriting')),
  skill text NOT NULL CHECK (skill IN ('listening','reading','writing','speaking','vocabulary','grammar','handwriting')),
  difficulty text NOT NULL CHECK (difficulty IN ('basic','intermediate','advanced')),
  prompt text NOT NULL,
  options jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(options) = 'array'),
  guidance jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(guidance) = 'object'),
  estimated_minutes integer NOT NULL CHECK (estimated_minutes BETWEEN 1 AND 180),
  position integer NOT NULL CHECK (position > 0),
  FOREIGN KEY (lesson_id, course_id) REFERENCES learning_lessons(id, course_id),
  FOREIGN KEY (lesson_id, language_code) REFERENCES learning_lessons(id, language_code),
  FOREIGN KEY (stimulus_id, lesson_id) REFERENCES learning_stimuli(id, lesson_id),
  UNIQUE (lesson_id, position), UNIQUE (id, lesson_id), UNIQUE (id, course_id), UNIQUE (id, language_code)
);
CREATE TABLE learning_exercise_keys (
  exercise_id uuid PRIMARY KEY REFERENCES learning_exercises(id),
  grading jsonb NOT NULL CHECK (jsonb_typeof(grading) = 'object'),
  explanation text NOT NULL,
  normalization_policy jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(normalization_policy) = 'object')
);
COMMENT ON TABLE learning_exercise_keys IS 'Server-only answer keys. Never include in lesson DTO or cache; transcript and guidance also require disclosure policy.';

CREATE TABLE learning_lexemes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language_code varchar(10) NOT NULL REFERENCES learning_languages(code),
  stable_key text NOT NULL,
  text text NOT NULL,
  normalized_text text NOT NULL,
  pronunciation text,
  normalized_pronunciation text,
  pronunciation_type text CHECK (pronunciation_type IN ('pinyin','ipa')),
  attributes jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
  import_id uuid NOT NULL REFERENCES learning_content_imports(id),
  UNIQUE (language_code, stable_key), UNIQUE (id, language_code)
);
CREATE INDEX learning_lexeme_lookup ON learning_lexemes(language_code, normalized_text text_pattern_ops);
CREATE INDEX learning_lexeme_pronunciation ON learning_lexemes(language_code, normalized_pronunciation text_pattern_ops);
CREATE TABLE learning_meanings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lexeme_id uuid NOT NULL REFERENCES learning_lexemes(id),
  locale varchar(10) NOT NULL DEFAULT 'vi',
  sense_index integer NOT NULL CHECK (sense_index > 0),
  gloss text NOT NULL,
  part_of_speech text,
  UNIQUE (lexeme_id, locale, sense_index)
);
CREATE INDEX learning_gloss_search ON learning_meanings USING gin(to_tsvector('simple', gloss));
CREATE TABLE learning_examples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lexeme_id uuid NOT NULL REFERENCES learning_lexemes(id),
  text text NOT NULL,
  explanation_locale varchar(10) NOT NULL DEFAULT 'vi',
  translation text NOT NULL,
  audio_path text
);
CREATE INDEX learning_examples_lexeme ON learning_examples(lexeme_id, explanation_locale);
CREATE TABLE learning_lesson_lexemes (
  lesson_id uuid NOT NULL,
  lexeme_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  PRIMARY KEY (lesson_id, lexeme_id), UNIQUE (lesson_id, position),
  FOREIGN KEY (lesson_id, language_code) REFERENCES learning_lessons(id, language_code),
  FOREIGN KEY (lexeme_id, language_code) REFERENCES learning_lexemes(id, language_code)
);
CREATE INDEX learning_lexeme_lessons ON learning_lesson_lexemes(lexeme_id, lesson_id);
CREATE TABLE learning_topics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language_code varchar(10) NOT NULL REFERENCES learning_languages(code),
  slug text NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  import_id uuid NOT NULL REFERENCES learning_content_imports(id),
  UNIQUE (language_code, slug), UNIQUE (id, language_code)
);
CREATE TABLE learning_topic_lexemes (
  topic_id uuid NOT NULL,
  lexeme_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  PRIMARY KEY (topic_id, lexeme_id), UNIQUE (topic_id, position),
  FOREIGN KEY (topic_id, language_code) REFERENCES learning_topics(id, language_code),
  FOREIGN KEY (lexeme_id, language_code) REFERENCES learning_lexemes(id, language_code)
);
CREATE TABLE learning_grammar_points (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language_code varchar(10) NOT NULL REFERENCES learning_languages(code),
  stable_key text NOT NULL,
  title text NOT NULL,
  difficulty text NOT NULL CHECK (difficulty IN ('basic','intermediate','advanced')),
  explanation text NOT NULL,
  import_id uuid NOT NULL REFERENCES learning_content_imports(id),
  UNIQUE (language_code, stable_key), UNIQUE (id, language_code)
);
CREATE TABLE learning_exercise_grammar (
  exercise_id uuid NOT NULL,
  grammar_point_id uuid NOT NULL,
  language_code varchar(10) NOT NULL,
  PRIMARY KEY (exercise_id, grammar_point_id),
  FOREIGN KEY (exercise_id, language_code) REFERENCES learning_exercises(id, language_code),
  FOREIGN KEY (grammar_point_id, language_code) REFERENCES learning_grammar_points(id, language_code)
);
