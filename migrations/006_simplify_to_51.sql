-- Forward-only conversion. Files 001-005 retain their deployed checksums.
SET LOCAL search_path = learning, pg_catalog;

-- These records cannot be represented by the remaining schema without a product
-- decision. Abort atomically instead of silently discarding a learner's practice.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM learning_characters)
    OR EXISTS (SELECT 1 FROM learning_lexeme_characters)
    OR EXISTS (SELECT 1 FROM learning_handwriting_practices) THEN
    RAISE EXCEPTION 'Handwriting data exists; archive/map it before applying migration 006';
  END IF;
  IF EXISTS (
    SELECT 1 FROM learning_exercise_grammar GROUP BY exercise_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'An exercise has multiple grammar points; resolve it before applying migration 006';
  END IF;
  IF EXISTS (
    SELECT 1 FROM learning_stimuli s JOIN learning_lessons l ON l.id = s.lesson_id
    WHERE l.content ? 'stimuli' AND jsonb_typeof(l.content->'stimuli') <> 'array'
  ) OR EXISTS (
    SELECT 1 FROM learning_stimuli s JOIN learning_lessons l ON l.id = s.lesson_id,
      LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l.content->'stimuli') = 'array'
        THEN l.content->'stimuli' ELSE '[]'::jsonb END) AS existing(item)
    WHERE existing.item->>'id' = s.id::text
  ) THEN
    RAISE EXCEPTION 'Lesson content has conflicting embedded stimuli';
  END IF;
  IF EXISTS (
    SELECT 1 FROM learning_examples e JOIN learning_lexemes l ON l.id = e.lexeme_id
    WHERE l.attributes ? 'examples' AND jsonb_typeof(l.attributes->'examples') <> 'array'
  ) OR EXISTS (
    SELECT 1 FROM learning_examples e JOIN learning_lexemes l ON l.id = e.lexeme_id,
      LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l.attributes->'examples') = 'array'
        THEN l.attributes->'examples' ELSE '[]'::jsonb END) AS existing(item)
    WHERE existing.item->>'id' = e.id::text
  ) THEN
    RAISE EXCEPTION 'Lexeme attributes have conflicting embedded examples';
  END IF;
END $$;

-- Keep configuration on its parent. A course's empty feature_flags inherits
-- language capabilities; the feature catalog becomes a code constant.
ALTER TABLE learning_courses ADD COLUMN feature_flags jsonb NOT NULL DEFAULT '{}'
  CHECK (jsonb_typeof(feature_flags) = 'object');
UPDATE learning_languages l SET capabilities = jsonb_set(
  l.capabilities, '{features}',
  coalesce((SELECT jsonb_object_agg(lf.feature_code, lf.enabled ORDER BY lf.feature_code)
    FROM learning_language_features lf WHERE lf.language_code = l.code AND lf.feature_code <> 'handwriting'), '{}'::jsonb), true)
WHERE EXISTS (SELECT 1 FROM learning_language_features lf WHERE lf.language_code = l.code);
UPDATE learning_courses c SET feature_flags = f.flags
FROM (SELECT course_id, jsonb_object_agg(feature_code, enabled ORDER BY feature_code) AS flags
  FROM learning_course_features WHERE feature_code <> 'handwriting' GROUP BY course_id) f WHERE f.course_id = c.id;

-- Preserve every stimulus UUID because exercises continue to reference it.
-- This is a representation change of published content, not an editorial edit.
ALTER TABLE learning_lessons DISABLE TRIGGER learning_lesson_revision_guard;
UPDATE learning_lessons l SET content = jsonb_set(
  l.content, '{stimuli}',
  coalesce(l.content->'stimuli', '[]'::jsonb) || s.items, true)
FROM (SELECT lesson_id, jsonb_agg(jsonb_build_object(
  'id', id, 'type', type, 'genre', genre, 'text', text,
  'mediaPath', media_path, 'transcript', transcript, 'metadata', metadata) ORDER BY id) AS items
  FROM learning_stimuli GROUP BY lesson_id) s WHERE s.lesson_id = l.id;
ALTER TABLE learning_lessons ENABLE TRIGGER learning_lesson_revision_guard;
ALTER TABLE learning_exercises DROP CONSTRAINT learning_exercises_stimulus_id_lesson_id_fkey;
COMMENT ON COLUMN learning_exercises.stimulus_id IS 'Optional UUID inside lesson.content.stimuli; validated by trigger and importer.';

UPDATE learning_lexemes l SET attributes = jsonb_set(
  l.attributes, '{examples}',
  coalesce(l.attributes->'examples', '[]'::jsonb) || e.items, true)
FROM (SELECT lexeme_id, jsonb_agg(jsonb_build_object(
  'id', id, 'text', text, 'explanationLocale', explanation_locale,
  'translation', translation, 'audioPath', audio_path) ORDER BY id) AS items
  FROM learning_examples GROUP BY lexeme_id) e WHERE e.lexeme_id = l.id;

ALTER TABLE learning_exercises ADD COLUMN grammar_point_id uuid;
ALTER TABLE learning_exercises DISABLE TRIGGER learning_exercise_freeze;
UPDATE learning_exercises e SET grammar_point_id = g.grammar_point_id
FROM learning_exercise_grammar g WHERE g.exercise_id = e.id;
ALTER TABLE learning_exercises ENABLE TRIGGER learning_exercise_freeze;
ALTER TABLE learning_exercises ADD CONSTRAINT learning_exercise_grammar_point_fkey
  FOREIGN KEY (grammar_point_id, language_code) REFERENCES learning_grammar_points(id, language_code);
CREATE INDEX learning_exercises_grammar_point ON learning_exercises(grammar_point_id)
  WHERE grammar_point_id IS NOT NULL;

ALTER TABLE learning_study_plans ADD COLUMN availability jsonb NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(availability) = 'array');
UPDATE learning_study_plans p SET availability = a.slots
FROM (SELECT plan_id, jsonb_agg(jsonb_build_object('id', id, 'weekday', weekday,
  'startTime', start_time::text, 'endTime', end_time::text) ORDER BY weekday, start_time, id) AS slots
  FROM learning_plan_availability GROUP BY plan_id) a WHERE a.plan_id = p.id;

ALTER TABLE learning_users ADD COLUMN notification_preferences jsonb NOT NULL DEFAULT
  '{"enabledTypes":["study_reminder","due_reminder","overdue_reminder"],"quietStart":"22:00:00","quietEnd":"07:00:00","timezone":"Asia/Ho_Chi_Minh","version":1}'
  CHECK (jsonb_typeof(notification_preferences) = 'object');
UPDATE learning_users u SET notification_preferences = jsonb_build_object(
  'enabledTypes', p.enabled_types, 'quietStart', p.quiet_start::text,
  'quietEnd', p.quiet_end::text, 'timezone', p.timezone,
  'version', p.version, 'updatedAt', p.updated_at)
FROM learning_notification_preferences p WHERE p.user_id = u.id;

ALTER TABLE learning_game_sessions ADD COLUMN answers jsonb NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(answers) = 'array');
UPDATE learning_game_sessions s SET answers = a.items
FROM (SELECT session_id, jsonb_agg(jsonb_build_object('questionId', question_id,
  'selectedId', selected_id, 'correct', correct, 'receivedAt', received_at)
  ORDER BY received_at, question_id) AS items FROM learning_game_answers GROUP BY session_id) a
WHERE a.session_id = s.id;

-- Keep moderation history in the existing append-only audit table.
INSERT INTO learning_audit_events(id, actor_id, action, entity_type, entity_id, metadata, created_at)
SELECT id, moderator_id, 'moderation.' || action, 'community_report', report_id,
  jsonb_build_object('groupId', group_id, 'reason', reason), created_at
FROM learning_moderation_actions;

-- Progress is a read model from attempts and self-practice events. An older
-- progress row that cannot be reconstructed blocks the migration.
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM learning_lesson_progress p
    LEFT JOIN (SELECT user_id, lesson_id, count(*)::integer AS attempts,
      max(correct_items) AS best_correct, max(total_items) AS total_items,
      min(submitted_at) AS completed_at
      FROM learning_attempts WHERE kind = 'lesson' GROUP BY user_id, lesson_id) a
      ON a.user_id = p.user_id AND a.lesson_id = p.lesson_id
    LEFT JOIN (SELECT user_id, lesson_id, max(occurred_at) AS practiced_at
      FROM learning_activities WHERE kind = 'self_practice' AND lesson_id IS NOT NULL
      GROUP BY user_id, lesson_id) s ON s.user_id = p.user_id AND s.lesson_id = p.lesson_id
    WHERE p.attempt_count <> coalesce(a.attempts, 0)
       OR p.best_correct <> coalesce(a.best_correct, 0)
       OR p.total_items <> coalesce(a.total_items, 0)
       OR p.completed_at IS DISTINCT FROM a.completed_at
       OR p.self_practiced_at IS DISTINCT FROM s.practiced_at
  ) THEN RAISE EXCEPTION 'Stored lesson progress cannot be reconstructed from attempts/activities'; END IF;
END $$;

DROP TABLE learning_handwriting_practices;
DROP TABLE learning_lexeme_characters;
DROP TABLE learning_characters;
DROP TABLE learning_exercise_grammar;
DROP TABLE learning_stimuli;
DROP TABLE learning_examples;
DROP TABLE learning_lesson_progress;
DROP TABLE learning_plan_availability;
DROP TABLE learning_game_answers;
DROP TABLE learning_moderation_actions;
DROP TABLE learning_notification_preferences;
DROP TABLE learning_course_features;
DROP TABLE learning_language_features;
DROP TABLE learning_features;

CREATE VIEW learning_lesson_progress AS
WITH objective AS (
  SELECT user_id, course_id, lesson_id, count(*)::integer AS attempt_count,
    max(correct_items) AS best_correct, max(total_items) AS total_items,
    min(submitted_at) AS completed_at, max(submitted_at) AS updated_at
  FROM learning_attempts WHERE kind = 'lesson' GROUP BY user_id, course_id, lesson_id
), self_practice AS (
  SELECT user_id, course_id, lesson_id, max(occurred_at) AS self_practiced_at
  FROM learning_activities WHERE kind = 'self_practice' AND lesson_id IS NOT NULL
  GROUP BY user_id, course_id, lesson_id
)
SELECT coalesce(o.user_id, s.user_id) AS user_id,
  coalesce(o.course_id, s.course_id) AS course_id,
  coalesce(o.lesson_id, s.lesson_id) AS lesson_id,
  coalesce(o.attempt_count, 0) AS attempt_count,
  coalesce(o.best_correct, 0) AS best_correct,
  coalesce(o.total_items, 0) AS total_items,
  s.self_practiced_at, o.completed_at,
  greatest(o.updated_at, s.self_practiced_at) AS updated_at
FROM objective o FULL JOIN self_practice s
  ON s.user_id = o.user_id AND s.course_id = o.course_id AND s.lesson_id = o.lesson_id;
COMMENT ON VIEW learning_lesson_progress IS 'Derived read model. Writes go to learning_attempts or learning_activities.';

CREATE FUNCTION learning_validate_embedded_stimulus() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE stimuli jsonb;
BEGIN
  IF NEW.stimulus_id IS NULL THEN RETURN NEW; END IF;
  SELECT content->'stimuli' INTO stimuli FROM learning_lessons WHERE id = NEW.lesson_id FOR UPDATE;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
    WHEN jsonb_typeof(stimuli) = 'array' THEN stimuli ELSE '[]'::jsonb END) AS item
    WHERE item->>'id' = NEW.stimulus_id::text) THEN
    RAISE EXCEPTION 'stimulus_id is absent from the exercise lesson';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_exercise_embedded_stimulus BEFORE INSERT OR UPDATE OF stimulus_id, lesson_id
ON learning_exercises FOR EACH ROW EXECUTE FUNCTION learning_validate_embedded_stimulus();

CREATE FUNCTION learning_validate_stimuli_on_publish() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
BEGIN
  IF NEW.status = 'published' AND EXISTS (
    SELECT 1 FROM learning_exercises e WHERE e.lesson_id = NEW.id AND e.stimulus_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(CASE
        WHEN jsonb_typeof(NEW.content->'stimuli') = 'array' THEN NEW.content->'stimuli'
        ELSE '[]'::jsonb END) AS item WHERE item->>'id' = e.stimulus_id::text)
  ) THEN RAISE EXCEPTION 'Published lesson has an exercise with a missing stimulus'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_lesson_embedded_stimuli BEFORE INSERT OR UPDATE ON learning_lessons
FOR EACH ROW EXECUTE FUNCTION learning_validate_stimuli_on_publish();

REVOKE ALL ON learning_lesson_progress FROM PUBLIC;
