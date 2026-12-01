-- Automatic AI rubric grading for writing and speaking assessment sections.
-- Seeds a non-login system reviewer identity so AI grades obey all existing rubric/review triggers
-- while still allowing human reviewers to override/rescore on appeal (version 2+).
SET LOCAL search_path = learning, pg_catalog;

INSERT INTO learning_users (id, display_name, ui_locale, explanation_locale, status)
VALUES ('00000000-0000-4000-8000-000000000001', 'AI Rubric Grader', 'vi', 'vi', 'active')
ON CONFLICT (id) DO NOTHING;

INSERT INTO learning_user_roles (user_id, role)
VALUES ('00000000-0000-4000-8000-000000000001', 'reviewer')
ON CONFLICT (user_id, role) DO NOTHING;

CREATE TABLE learning_assessment_ai_jobs (
  attempt_id uuid NOT NULL,
  section_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  locked_until timestamptz,
  last_error text CHECK (last_error IS NULL OR length(last_error) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, section_id),
  FOREIGN KEY (attempt_id, section_id) REFERENCES learning_assessment_section_results(attempt_id, section_id)
);

CREATE INDEX learning_assessment_ai_jobs_pending
  ON learning_assessment_ai_jobs(status, locked_until, created_at)
  WHERE status IN ('pending', 'processing');
