-- Additive migration: keep all existing content, attempts and community tables.
SET LOCAL search_path = learning, pg_catalog;

UPDATE learning_languages SET capabilities = jsonb_set(
  capabilities, '{features}', coalesce(capabilities->'features', '{}'::jsonb)
    || '{"community":false}'::jsonb, true)
WHERE code IN ('en','zh');
UPDATE learning_courses SET feature_flags = feature_flags || '{"community":false}'::jsonb
WHERE language_code IN ('en','zh');

CREATE TABLE learning_practice_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  course_id uuid NOT NULL,
  lesson_id uuid NOT NULL,
  content_version integer NOT NULL,
  client_request_id uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  exercise_ids uuid[] NOT NULL,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','completed','abandoned')),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (user_id, course_id) REFERENCES learning_enrollments(user_id, course_id),
  FOREIGN KEY (lesson_id, course_id) REFERENCES learning_lessons(id, course_id),
  FOREIGN KEY (lesson_id, content_version) REFERENCES learning_lessons(id, revision),
  UNIQUE (user_id, client_request_id),
  UNIQUE (id, lesson_id),
  CHECK (cardinality(exercise_ids) > 0),
  CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CHECK (completed_at IS NULL OR completed_at >= started_at)
);
CREATE INDEX learning_practice_session_history
  ON learning_practice_sessions(user_id, course_id, lesson_id, started_at DESC);
CREATE UNIQUE INDEX learning_practice_one_open_lesson
  ON learning_practice_sessions(user_id, lesson_id) WHERE status = 'in_progress';

CREATE TABLE learning_practice_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  lesson_id uuid NOT NULL,
  exercise_id uuid NOT NULL,
  retry_of_answer_id uuid,
  client_request_id uuid NOT NULL,
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  answer jsonb NOT NULL CHECK (jsonb_typeof(answer) IN ('string','array','object','number','boolean')),
  is_correct boolean NOT NULL,
  feedback jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(feedback) = 'object'),
  answered_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (session_id, lesson_id) REFERENCES learning_practice_sessions(id, lesson_id),
  FOREIGN KEY (exercise_id, lesson_id) REFERENCES learning_exercises(id, lesson_id),
  UNIQUE (id, session_id, exercise_id),
  FOREIGN KEY (retry_of_answer_id, session_id, exercise_id)
    REFERENCES learning_practice_answers(id, session_id, exercise_id),
  UNIQUE (session_id, client_request_id),
  UNIQUE (retry_of_answer_id),
  CHECK (retry_of_answer_id IS NULL OR retry_of_answer_id <> id)
);
CREATE UNIQUE INDEX learning_practice_first_answer
  ON learning_practice_answers(session_id, exercise_id) WHERE retry_of_answer_id IS NULL;
CREATE INDEX learning_practice_answer_history
  ON learning_practice_answers(session_id, exercise_id, answered_at);
COMMENT ON TABLE learning_practice_sessions IS 'One mobile lesson run. Required objective exercise IDs are captured by the database from the published revision, never supplied by the client.';
COMMENT ON TABLE learning_practice_answers IS 'Append-only server-graded answers. First answers determine score; retries preserve initial performance. API must grade using private keys and enforce session ownership.';

CREATE FUNCTION learning_guard_practice_session() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE lesson learning_lessons; required uuid[]; answered integer;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Practice history cannot be deleted'; END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO lesson FROM learning_lessons WHERE id = NEW.lesson_id FOR UPDATE;
    IF NOT FOUND OR lesson.status <> 'published' OR lesson.purpose = 'assessment_bank'
      OR lesson.course_id <> NEW.course_id OR lesson.revision <> NEW.content_version THEN
      RAISE EXCEPTION 'Practice requires an accessible published lesson revision';
    END IF;
    SELECT array_agg(id ORDER BY position) INTO required FROM learning_exercises
      WHERE lesson_id = NEW.lesson_id AND type NOT IN ('writing','speaking','handwriting');
    IF coalesce(cardinality(required), 0) = 0 THEN
      RAISE EXCEPTION 'Practice requires objective exercises';
    END IF;
    -- Ignore no client-selected subset: every objective item is required.
    NEW.exercise_ids := required;
    NEW.status := 'in_progress'; NEW.started_at := now(); NEW.completed_at := NULL;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'completed_at') IS DISTINCT FROM
     (to_jsonb(OLD) - 'status' - 'completed_at') THEN
    RAISE EXCEPTION 'Practice session identity and snapshot are immutable';
  END IF;
  IF OLD.status <> 'in_progress' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Closed practice session cannot change';
  END IF;
  IF NEW.status = 'completed' AND OLD.status = 'in_progress' THEN
    SELECT count(*) INTO answered FROM learning_practice_answers
      WHERE session_id = NEW.id AND retry_of_answer_id IS NULL;
    IF answered <> cardinality(NEW.exercise_ids) THEN
      RAISE EXCEPTION 'Answer every required exercise before completing practice';
    END IF;
    NEW.completed_at := now();
  ELSIF NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
    RAISE EXCEPTION 'Completion time is managed by the database';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_practice_session_guard BEFORE INSERT OR UPDATE OR DELETE
  ON learning_practice_sessions FOR EACH ROW EXECUTE FUNCTION learning_guard_practice_session();

CREATE FUNCTION learning_guard_practice_answer() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE session learning_practice_sessions;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Practice answers are append-only'; END IF;
  -- Serialize responses and closure for one session, including parallel devices.
  SELECT * INTO session FROM learning_practice_sessions WHERE id = NEW.session_id FOR UPDATE;
  IF NOT FOUND OR NEW.lesson_id <> session.lesson_id
    OR NOT (NEW.exercise_id = ANY(session.exercise_ids)) THEN
    RAISE EXCEPTION 'Exercise does not belong to this practice snapshot';
  END IF;
  IF session.status = 'abandoned' OR
    (session.status = 'completed' AND NEW.retry_of_answer_id IS NULL) THEN
    RAISE EXCEPTION 'Closed session accepts only explicit retries after completion';
  END IF;
  NEW.answered_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER learning_practice_answer_guard BEFORE INSERT OR UPDATE OR DELETE
  ON learning_practice_answers FOR EACH ROW EXECUTE FUNCTION learning_guard_practice_answer();

CREATE FUNCTION learning_finish_practice_session() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
BEGIN
  IF NEW.retry_of_answer_id IS NULL THEN
    UPDATE learning_practice_sessions s SET status = 'completed'
    WHERE s.id = NEW.session_id AND s.status = 'in_progress'
      AND cardinality(s.exercise_ids) = (SELECT count(*) FROM learning_practice_answers a
        WHERE a.session_id = s.id AND a.retry_of_answer_id IS NULL);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_practice_finish AFTER INSERT ON learning_practice_answers
  FOR EACH ROW EXECUTE FUNCTION learning_finish_practice_session();

-- The batch endpoint remains supported, but a one-question request must not be
-- mistaken for a full lesson attempt. Historical rows are not rewritten.
CREATE FUNCTION learning_validate_full_lesson_attempt() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE required integer; supplied integer; distinct_ids integer;
BEGIN
  IF NEW.kind <> 'lesson' THEN RETURN NEW; END IF;
  SELECT count(*) INTO required FROM learning_exercises
    WHERE lesson_id = NEW.lesson_id AND type NOT IN ('writing','speaking','handwriting');
  SELECT count(*), count(DISTINCT a->>'exerciseId') INTO supplied, distinct_ids
    FROM jsonb_array_elements(NEW.answers) a;
  IF required = 0 OR NEW.total_items <> required OR supplied <> required OR distinct_ids <> required
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.answers) a
      WHERE NOT EXISTS (SELECT 1 FROM learning_exercises e WHERE e.lesson_id = NEW.lesson_id
        AND e.type NOT IN ('writing','speaking','handwriting') AND e.id::text = a->>'exerciseId')) THEN
    RAISE EXCEPTION 'A lesson attempt must contain every objective exercise exactly once';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_full_lesson_attempt BEFORE INSERT OR UPDATE ON learning_attempts
  FOR EACH ROW EXECUTE FUNCTION learning_validate_full_lesson_attempt();

CREATE OR REPLACE VIEW learning_lesson_progress AS
WITH completed_runs AS (
  SELECT user_id, course_id, lesson_id, correct_items, total_items, submitted_at AS completed_at
  FROM learning_attempts WHERE kind = 'lesson'
  UNION ALL
  SELECT s.user_id, s.course_id, s.lesson_id,
    count(*) FILTER (WHERE a.is_correct)::integer AS correct_items,
    cardinality(s.exercise_ids) AS total_items, s.completed_at
  FROM learning_practice_sessions s JOIN learning_practice_answers a
    ON a.session_id = s.id AND a.retry_of_answer_id IS NULL
  WHERE s.status = 'completed'
  GROUP BY s.id
), objective AS (
  SELECT user_id, course_id, lesson_id, count(*)::integer AS attempt_count,
    max(correct_items) AS best_correct, max(total_items) AS total_items,
    min(completed_at) AS completed_at, max(completed_at) AS updated_at
  FROM completed_runs GROUP BY user_id, course_id, lesson_id
), mobile AS (
  SELECT s.user_id, s.course_id, s.lesson_id, max(cardinality(s.exercise_ids)) AS total_items,
    max(greatest(s.started_at, a.answered_at)) AS updated_at
  FROM learning_practice_sessions s LEFT JOIN learning_practice_answers a ON a.session_id = s.id
  GROUP BY s.user_id, s.course_id, s.lesson_id
), self_practice AS (
  SELECT user_id, course_id, lesson_id, max(occurred_at) AS self_practiced_at
  FROM learning_activities WHERE kind = 'self_practice' AND lesson_id IS NOT NULL
  GROUP BY user_id, course_id, lesson_id
), contexts AS (
  SELECT user_id, course_id, lesson_id FROM objective UNION
  SELECT user_id, course_id, lesson_id FROM mobile UNION
  SELECT user_id, course_id, lesson_id FROM self_practice
)
SELECT c.user_id, c.course_id, c.lesson_id,
  coalesce(o.attempt_count, 0) AS attempt_count,
  coalesce(o.best_correct, 0) AS best_correct,
  coalesce(o.total_items, m.total_items, 0) AS total_items,
  s.self_practiced_at, o.completed_at,
  greatest(o.updated_at, m.updated_at, s.self_practiced_at) AS updated_at
FROM contexts c LEFT JOIN objective o USING (user_id, course_id, lesson_id)
  LEFT JOIN mobile m USING (user_id, course_id, lesson_id)
  LEFT JOIN self_practice s USING (user_id, course_id, lesson_id);
COMMENT ON VIEW learning_lesson_progress IS 'Completed full lesson attempts and mobile runs; partial runs never set completed_at. Retried answers do not overwrite first-answer scores.';

REVOKE ALL ON learning_practice_sessions, learning_practice_answers FROM PUBLIC;
REVOKE ALL ON FUNCTION learning_guard_practice_session(), learning_guard_practice_answer(),
  learning_finish_practice_session(), learning_validate_full_lesson_attempt() FROM PUBLIC;
