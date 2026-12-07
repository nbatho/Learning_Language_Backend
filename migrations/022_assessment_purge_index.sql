-- Index for the retention job (job:assessment-purge): attempts past purge_after not yet purged.
SET LOCAL search_path = learning, pg_catalog;

CREATE INDEX learning_assessment_purgeable ON learning_assessment_attempts(purge_after) WHERE purged_at IS NULL;
