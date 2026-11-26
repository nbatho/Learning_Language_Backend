-- Indexes for the cron jobs: overdue assessment attempts (job:assessment-expiry) and media of deleted
-- accounts (job:media-cleanup). Expired media already use learning_media_cleanup (migration 002).
SET LOCAL search_path = learning, pg_catalog;

CREATE INDEX learning_assessment_overdue ON learning_assessment_attempts(expires_at) WHERE status = 'in_progress';
CREATE INDEX learning_media_owner_live ON learning_media_objects(owner_id) WHERE status <> 'deleted';
