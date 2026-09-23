SET LOCAL search_path = learning, pg_catalog;

CREATE FUNCTION learning_guard_revision() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
BEGIN
  IF OLD.published_at IS NOT NULL THEN
    IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Published revisions cannot be deleted'; END IF;
    IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status')
       OR NEW.status NOT IN ('published','archived') THEN
      RAISE EXCEPTION 'Published revision is immutable; create a new revision';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_lesson_revision_guard BEFORE UPDATE OR DELETE ON learning_lessons
FOR EACH ROW EXECUTE FUNCTION learning_guard_revision();
CREATE TRIGGER learning_assessment_revision_guard BEFORE UPDATE OR DELETE ON learning_assessments
FOR EACH ROW EXECUTE FUNCTION learning_guard_revision();

-- Lock the same parent row as publication. Check both OLD and NEW when a child moves.
CREATE FUNCTION learning_guard_lesson_child() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE parent_id uuid; row_data jsonb; published timestamptz;
BEGIN
  FOR row_data IN SELECT value FROM jsonb_array_elements(
    CASE TG_OP WHEN 'INSERT' THEN jsonb_build_array(to_jsonb(NEW))
    WHEN 'DELETE' THEN jsonb_build_array(to_jsonb(OLD))
    ELSE jsonb_build_array(to_jsonb(OLD), to_jsonb(NEW)) END)
  LOOP
    IF TG_TABLE_NAME = 'learning_exercise_keys' THEN
      SELECT lesson_id INTO parent_id FROM learning_exercises WHERE id = (row_data->>'exercise_id')::uuid;
    ELSE parent_id := (row_data->>'lesson_id')::uuid;
    END IF;
    SELECT published_at INTO published FROM learning_lessons WHERE id = parent_id FOR UPDATE;
    IF published IS NOT NULL THEN RAISE EXCEPTION 'Children of a published lesson are immutable'; END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_stimulus_freeze BEFORE INSERT OR UPDATE OR DELETE ON learning_stimuli FOR EACH ROW EXECUTE FUNCTION learning_guard_lesson_child();
CREATE TRIGGER learning_exercise_freeze BEFORE INSERT OR UPDATE OR DELETE ON learning_exercises FOR EACH ROW EXECUTE FUNCTION learning_guard_lesson_child();
CREATE TRIGGER learning_answer_key_freeze BEFORE INSERT OR UPDATE OR DELETE ON learning_exercise_keys FOR EACH ROW EXECUTE FUNCTION learning_guard_lesson_child();
CREATE TRIGGER learning_lesson_words_freeze BEFORE INSERT OR UPDATE OR DELETE ON learning_lesson_lexemes FOR EACH ROW EXECUTE FUNCTION learning_guard_lesson_child();
CREATE TRIGGER learning_prerequisite_freeze BEFORE INSERT OR UPDATE OR DELETE ON learning_lesson_prerequisites FOR EACH ROW EXECUTE FUNCTION learning_guard_lesson_child();

CREATE FUNCTION learning_guard_assessment_child() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE row_data jsonb; published timestamptz;
BEGIN
  FOR row_data IN SELECT value FROM jsonb_array_elements(
    CASE TG_OP WHEN 'INSERT' THEN jsonb_build_array(to_jsonb(NEW))
    WHEN 'DELETE' THEN jsonb_build_array(to_jsonb(OLD))
    ELSE jsonb_build_array(to_jsonb(OLD), to_jsonb(NEW)) END)
  LOOP
    SELECT published_at INTO published FROM learning_assessments
    WHERE id = (row_data->>'assessment_id')::uuid FOR UPDATE;
    IF published IS NOT NULL THEN RAISE EXCEPTION 'Children of a published assessment are immutable'; END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_sections_freeze BEFORE INSERT OR UPDATE OR DELETE ON learning_assessment_sections FOR EACH ROW EXECUTE FUNCTION learning_guard_assessment_child();
CREATE TRIGGER learning_items_freeze BEFORE INSERT OR UPDATE OR DELETE ON learning_assessment_items FOR EACH ROW EXECUTE FUNCTION learning_guard_assessment_child();

CREATE FUNCTION learning_validate_publication() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE section_count integer; four_skill_count integer;
BEGIN
  IF NEW.status <> 'published' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM learning_content_imports WHERE id = NEW.import_id AND status = 'approved') THEN
    RAISE EXCEPTION 'Publication requires an approved content import';
  END IF;
  IF TG_TABLE_NAME = 'learning_lessons' THEN
    IF NOT EXISTS (SELECT 1 FROM learning_exercises WHERE lesson_id = NEW.id) THEN
      RAISE EXCEPTION 'Published lesson requires exercises';
    END IF;
    IF EXISTS (SELECT 1 FROM learning_exercises e LEFT JOIN learning_exercise_keys k ON k.exercise_id = e.id
      WHERE e.lesson_id = NEW.id AND e.type NOT IN ('writing','speaking','handwriting') AND k.exercise_id IS NULL) THEN
      RAISE EXCEPTION 'Objective exercises require server answer keys';
    END IF;
  ELSE
    SELECT count(*), count(*) FILTER (WHERE skill IN ('listening','reading','writing','speaking'))
      INTO section_count, four_skill_count FROM learning_assessment_sections WHERE assessment_id = NEW.id;
    IF section_count = 0 OR (NEW.kind = 'module_final' AND (section_count <> 4 OR four_skill_count <> 4)) THEN
      RAISE EXCEPTION 'Module final requires exactly four distinct skills';
    END IF;
    IF EXISTS (SELECT 1 FROM learning_assessment_sections s WHERE s.assessment_id = NEW.id
      AND NOT EXISTS (SELECT 1 FROM learning_assessment_items i WHERE i.section_id = s.id)) THEN
      RAISE EXCEPTION 'Every assessment section requires items';
    END IF;
    IF EXISTS (SELECT 1 FROM learning_assessment_items i
      JOIN learning_assessment_sections s ON s.id = i.section_id
      JOIN learning_exercises e ON e.id = i.exercise_id JOIN learning_lessons l ON l.id = e.lesson_id
      WHERE i.assessment_id = NEW.id AND (e.skill <> s.skill OR l.published_at IS NULL OR l.purpose <> 'assessment_bank')) THEN
      RAISE EXCEPTION 'Assessment items require matching skills and published assessment-bank revisions';
    END IF;
    IF (SELECT sum(duration_minutes) FROM learning_assessment_sections WHERE assessment_id = NEW.id) <> NEW.duration_minutes THEN
      RAISE EXCEPTION 'Section durations must sum to assessment duration';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_lesson_publish BEFORE INSERT OR UPDATE ON learning_lessons FOR EACH ROW EXECUTE FUNCTION learning_validate_publication();
CREATE TRIGGER learning_assessment_publish BEFORE INSERT OR UPDATE ON learning_assessments FOR EACH ROW EXECUTE FUNCTION learning_validate_publication();

CREATE FUNCTION learning_guard_response() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE attempt learning_assessment_attempts; media learning_media_objects;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Retain response identity; purge sensitive fields instead'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.id, NEW.attempt_id, NEW.assessment_id, NEW.user_id, NEW.item_id)
      IS DISTINCT FROM (OLD.id, OLD.attempt_id, OLD.assessment_id, OLD.user_id, OLD.item_id) THEN
    RAISE EXCEPTION 'Response identity is immutable';
  END IF;
  SELECT * INTO attempt FROM learning_assessment_attempts WHERE id = NEW.attempt_id FOR UPDATE;
  IF TG_OP = 'INSERT' OR NEW.answer IS DISTINCT FROM OLD.answer OR NEW.media_id IS DISTINCT FROM OLD.media_id THEN
    IF attempt.status <> 'in_progress' OR attempt.expires_at <= now() THEN
      IF NOT (TG_OP = 'UPDATE' AND attempt.purge_after IS NOT NULL AND attempt.purge_after <= now()
        AND NEW.purged_at IS NOT NULL AND NEW.answer IS NULL AND NEW.media_id IS NULL) THEN
        RAISE EXCEPTION 'Answers are frozen after submission or expiry';
      END IF;
    END IF;
  END IF;
  IF NEW.media_id IS NOT NULL THEN
    SELECT * INTO media FROM learning_media_objects WHERE id = NEW.media_id;
    -- Existing graded responses can still be read/updated after their media expires.
    IF TG_OP = 'INSERT' OR NEW.media_id IS DISTINCT FROM OLD.media_id THEN
      IF media.status <> 'ready' OR media.expires_at <= now() THEN RAISE EXCEPTION 'Media is not ready'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_response_guard BEFORE INSERT OR UPDATE OR DELETE ON learning_assessment_responses FOR EACH ROW EXECUTE FUNCTION learning_guard_response();

CREATE FUNCTION learning_validate_score() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE expected_rubric uuid; expected_section uuid; actual_section uuid; total numeric;
BEGIN
  SELECT s.rubric_id, s.id INTO expected_rubric, expected_section
    FROM learning_assessment_responses r JOIN learning_assessment_items i ON i.id = r.item_id
    JOIN learning_assessment_sections s ON s.id = i.section_id WHERE r.id = NEW.response_id;
  SELECT section_id INTO actual_section FROM learning_review_assignments
    WHERE id = NEW.review_assignment_id AND status <> 'revoked';
  IF expected_rubric IS DISTINCT FROM NEW.rubric_id OR expected_section IS DISTINCT FROM actual_section THEN
    RAISE EXCEPTION 'Reviewer section or rubric does not match response';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM learning_assessment_attempts WHERE id = NEW.attempt_id AND status IN ('pending_review','graded')) THEN
    RAISE EXCEPTION 'Only submitted attempts may be scored';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.criteria) AS c
    WHERE jsonb_typeof(c) <> 'number' OR c::text::numeric NOT BETWEEN 0 AND 5) THEN
    RAISE EXCEPTION 'Rubric criteria must be four numbers from 0 to 5';
  END IF;
  SELECT sum(c::text::numeric) INTO total FROM jsonb_array_elements(NEW.criteria) AS c;
  IF NEW.score <> total / 20 * 100 THEN RAISE EXCEPTION 'Rubric score must equal sum(criteria)/20*100'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_score_validate BEFORE INSERT ON learning_rubric_scores FOR EACH ROW EXECUTE FUNCTION learning_validate_score();

CREATE FUNCTION learning_append_only() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
BEGIN RAISE EXCEPTION 'Append-only record; insert a new version'; END $$;
CREATE TRIGGER learning_rubric_immutable BEFORE UPDATE OR DELETE ON learning_rubrics FOR EACH ROW EXECUTE FUNCTION learning_append_only();
CREATE TRIGGER learning_audit_immutable BEFORE UPDATE OR DELETE ON learning_audit_events FOR EACH ROW EXECUTE FUNCTION learning_append_only();
CREATE TRIGGER learning_moderation_immutable BEFORE UPDATE OR DELETE ON learning_moderation_actions FOR EACH ROW EXECUTE FUNCTION learning_append_only();

CREATE FUNCTION learning_guard_score_history() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.feedback IS NULL
    AND (to_jsonb(NEW) - 'feedback' - 'change_reason') = (to_jsonb(OLD) - 'feedback' - 'change_reason')
    AND NEW.change_reason = 'retention_purge'
    AND EXISTS (SELECT 1 FROM learning_assessment_attempts WHERE id = OLD.attempt_id AND purge_after <= now()) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Score history is append-only except for expired feedback redaction';
END $$;
CREATE TRIGGER learning_score_history BEFORE UPDATE OR DELETE ON learning_rubric_scores FOR EACH ROW EXECUTE FUNCTION learning_guard_score_history();

-- Deferred validation allows section results and summary to change in one transaction.
CREATE FUNCTION learning_validate_final_result() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE attempt_id uuid; attempt learning_assessment_attempts; assessment learning_assessments;
  expected_count integer; graded_count integer; expected_total numeric; minimum_score numeric;
BEGIN
  IF TG_TABLE_NAME = 'learning_assessment_attempts' THEN attempt_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN attempt_id := OLD.attempt_id;
  ELSE
    IF TG_OP = 'UPDATE' AND (NEW.attempt_id, NEW.section_id, NEW.assessment_id, NEW.course_id)
      IS DISTINCT FROM (OLD.attempt_id, OLD.section_id, OLD.assessment_id, OLD.course_id) THEN
      RAISE EXCEPTION 'Section result identity is immutable';
    END IF;
    attempt_id := NEW.attempt_id;
  END IF;
  SELECT * INTO attempt FROM learning_assessment_attempts WHERE id = attempt_id;
  IF attempt.status IS DISTINCT FROM 'graded' THEN RETURN NULL; END IF;
  SELECT * INTO assessment FROM learning_assessments WHERE id = attempt.assessment_id;
  SELECT count(*) INTO expected_count FROM learning_assessment_sections WHERE assessment_id = assessment.id;
  SELECT count(*), min(score) INTO graded_count, minimum_score FROM learning_assessment_section_results r
    WHERE r.attempt_id = attempt.id AND r.status = 'graded';
  IF expected_count = 0 OR graded_count <> expected_count THEN RAISE EXCEPTION 'All sections must be graded before final result'; END IF;
  IF assessment.kind = 'module_final' THEN
    SELECT round(avg(score), 2) INTO expected_total FROM learning_assessment_section_results r WHERE r.attempt_id = attempt.id;
  ELSE
    SELECT round(sum(r.score * w.points) / sum(w.points), 2) INTO expected_total
      FROM learning_assessment_section_results r JOIN
        (SELECT section_id, sum(points) AS points FROM learning_assessment_items GROUP BY section_id) w ON w.section_id = r.section_id
      WHERE r.attempt_id = attempt.id;
  END IF;
  IF attempt.total_score IS DISTINCT FROM expected_total OR attempt.passed IS DISTINCT FROM
    (expected_total >= assessment.pass_total AND minimum_score >= assessment.pass_each_skill) THEN
    RAISE EXCEPTION 'Final score or pass result does not match section results';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER learning_final_result_check AFTER INSERT OR UPDATE ON learning_assessment_attempts
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION learning_validate_final_result();
CREATE CONSTRAINT TRIGGER learning_section_result_check AFTER INSERT OR UPDATE OR DELETE ON learning_assessment_section_results
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION learning_validate_final_result();

-- Extra defence if Supabase roles exist. Never add learning to exposed schemas.
REVOKE ALL ON ALL TABLES IN SCHEMA learning FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA learning FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA learning REVOKE ALL ON TABLES FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA learning REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA learning FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA learning FROM %I', role_name);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA learning FROM %I', role_name);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA learning REVOKE ALL ON TABLES FROM %I', role_name);
      EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA learning REVOKE EXECUTE ON FUNCTIONS FROM %I', role_name);
    END IF;
  END LOOP;
END $$;
