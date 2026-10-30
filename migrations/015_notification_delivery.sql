-- Notification worker support. A revoked device keeps its row (deliveries reference it) but drops its
-- push token, so the same token can be registered again, by another account or after a new login.
-- Devices are bound to the auth session that registered them: logout, refresh replay and session expiry
-- stop pushes. Events keep the reason they were skipped, cancelled or failed; history is listed by user.
SET LOCAL search_path = learning, pg_catalog;

ALTER TABLE learning_device_tokens ALTER COLUMN token DROP NOT NULL;
ALTER TABLE learning_device_tokens DROP CONSTRAINT learning_device_tokens_token_key;
UPDATE learning_device_tokens SET enabled = false WHERE revoked_at IS NOT NULL;
UPDATE learning_device_tokens SET token = NULL, revoked_at = coalesce(revoked_at, now()) WHERE NOT enabled;
CREATE UNIQUE INDEX learning_device_token_unique ON learning_device_tokens(token) WHERE token IS NOT NULL;
ALTER TABLE learning_device_tokens ADD CONSTRAINT learning_device_tokens_state_check CHECK (
  (enabled AND token IS NOT NULL AND revoked_at IS NULL) OR
  (NOT enabled AND token IS NULL AND revoked_at IS NOT NULL)
);
ALTER TABLE learning_device_tokens ADD CONSTRAINT learning_device_tokens_token_length CHECK (length(token) BETWEEN 1 AND 4096);
ALTER TABLE learning_device_tokens ADD COLUMN session_id uuid REFERENCES learning_auth_sessions(id);
CREATE INDEX learning_device_tokens_session ON learning_device_tokens(session_id) WHERE enabled;
CREATE INDEX learning_device_tokens_active ON learning_device_tokens(user_id, last_seen_at) WHERE enabled;

ALTER TABLE learning_notification_events ADD COLUMN error_code text
  CHECK (error_code IS NULL OR length(error_code) BETWEEN 1 AND 80);
CREATE INDEX learning_notification_history ON learning_notification_events(user_id, scheduled_at DESC, id DESC);
CREATE INDEX learning_delivery_event ON learning_notification_deliveries(event_id, status);
