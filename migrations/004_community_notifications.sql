SET LOCAL search_path = learning, pg_catalog;

CREATE TABLE learning_community_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  language_code varchar(10) NOT NULL REFERENCES learning_languages(code),
  topic_id uuid,
  title text NOT NULL,
  rules text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  FOREIGN KEY (topic_id, language_code) REFERENCES learning_topics(id, language_code)
);
CREATE TABLE learning_community_memberships (
  group_id uuid NOT NULL REFERENCES learning_community_groups(id),
  user_id uuid NOT NULL REFERENCES learning_users(id),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member','moderator')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','left','banned')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE TABLE learning_community_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 5000),
  status text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible','hidden','deleted')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (group_id, author_id) REFERENCES learning_community_memberships(group_id, user_id),
  UNIQUE (id, group_id)
);
CREATE INDEX learning_group_feed ON learning_community_posts(group_id, status, created_at DESC, id);
CREATE TABLE learning_community_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL,
  group_id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'visible' CHECK (status IN ('visible','hidden','deleted')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (post_id, group_id) REFERENCES learning_community_posts(id, group_id),
  FOREIGN KEY (group_id, author_id) REFERENCES learning_community_memberships(group_id, user_id),
  UNIQUE (id, group_id)
);
CREATE INDEX learning_post_comments ON learning_community_comments(post_id, status, created_at, id);
CREATE TABLE learning_community_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES learning_community_groups(id),
  reporter_id uuid NOT NULL REFERENCES learning_users(id),
  post_id uuid,
  comment_id uuid,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','resolved','dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (post_id, group_id) REFERENCES learning_community_posts(id, group_id),
  FOREIGN KEY (comment_id, group_id) REFERENCES learning_community_comments(id, group_id),
  UNIQUE (id, group_id),
  CHECK (num_nonnulls(post_id, comment_id) = 1)
);
CREATE INDEX learning_report_queue ON learning_community_reports(group_id, status, created_at);
CREATE TABLE learning_moderation_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL,
  group_id uuid NOT NULL,
  moderator_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('hide','restore','dismiss')),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (report_id, group_id) REFERENCES learning_community_reports(id, group_id),
  FOREIGN KEY (group_id, moderator_id) REFERENCES learning_community_memberships(group_id, user_id)
);
CREATE TABLE learning_notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES learning_users(id),
  enabled_types text[] NOT NULL DEFAULT ARRAY['study_reminder','due_reminder','overdue_reminder'],
  quiet_start time NOT NULL DEFAULT '22:00',
  quiet_end time NOT NULL DEFAULT '07:00',
  timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (enabled_types <@ ARRAY['study_reminder','due_reminder','overdue_reminder']::text[])
);
CREATE TABLE learning_device_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES learning_users(id),
  installation_id uuid NOT NULL,
  token text NOT NULL UNIQUE,
  platform text NOT NULL DEFAULT 'android' CHECK (platform = 'android'),
  enabled boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (id, user_id), UNIQUE (user_id, installation_id)
);
CREATE UNIQUE INDEX learning_one_device_account ON learning_device_tokens(installation_id) WHERE enabled;
CREATE TABLE learning_notification_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES learning_users(id),
  task_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('study_reminder','due_reminder','overdue_reminder')),
  schedule_version integer NOT NULL CHECK (schedule_version > 0),
  event_key text NOT NULL UNIQUE,
  scheduled_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed','cancelled','skipped')),
  claim_until timestamptz,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 3),
  next_attempt_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (task_id, user_id) REFERENCES learning_plan_tasks(id, user_id),
  UNIQUE (user_id, task_id, type, schedule_version), UNIQUE (id, user_id),
  CHECK (expires_at > scheduled_at),
  CHECK (event_key = user_id::text || '/' || task_id::text || '/' || type || '/' || schedule_version::text)
);
CREATE INDEX learning_notification_queue ON learning_notification_events(status, next_attempt_at, scheduled_at);
CREATE TABLE learning_notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  device_id uuid NOT NULL,
  user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','gateway_accepted','device_confirmed','failed','cancelled')),
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 3),
  claim_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  gateway_message_id text,
  gateway_accepted_at timestamptz,
  displayed_at timestamptz,
  opened_at timestamptz,
  error_code text,
  FOREIGN KEY (event_id, user_id) REFERENCES learning_notification_events(id, user_id),
  FOREIGN KEY (device_id, user_id) REFERENCES learning_device_tokens(id, user_id),
  UNIQUE (event_id, device_id)
);
CREATE INDEX learning_delivery_queue ON learning_notification_deliveries(status, next_attempt_at);
CREATE TABLE learning_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES learning_users(id),
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE learning_audit_events IS 'Append-only service audit; metadata must not contain tokens, essays, recordings or personal content.';
CREATE INDEX learning_audit_entity ON learning_audit_events(entity_type, entity_id, created_at);
