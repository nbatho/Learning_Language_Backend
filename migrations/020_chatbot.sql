-- Learning chatbot conversations and messages.
-- Keeps AI conversation history per user and language, with composite FKs to prevent cross-user
-- or cross-language references, deterministic per-session sequence numbering, and idempotent
-- client_request_id deduplication for mobile retries.
SET LOCAL search_path = learning, pg_catalog;

CREATE TABLE learning_chat_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES learning_users(id),
  language_code varchar(10) NOT NULL REFERENCES learning_languages(code),
  course_id uuid,
  title text NOT NULL DEFAULT '' CHECK (length(title) <= 120),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'deleted')),
  message_count integer NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id),
  FOREIGN KEY (course_id, language_code) REFERENCES learning_courses(id, language_code)
);

CREATE TABLE learning_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  user_id uuid NOT NULL,
  sequence_no integer NOT NULL CHECK (sequence_no >= 1),
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 8000),
  reply_to_message_id uuid,
  client_request_id text CHECK (client_request_id IS NULL OR length(btrim(client_request_id)) BETWEEN 1 AND 128),
  model text CHECK (model IS NULL OR length(btrim(model)) BETWEEN 1 AND 120),
  prompt_tokens integer CHECK (prompt_tokens IS NULL OR prompt_tokens >= 0),
  completion_tokens integer CHECK (completion_tokens IS NULL OR completion_tokens >= 0),
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, sequence_no),
  UNIQUE (id, session_id),
  FOREIGN KEY (session_id, user_id) REFERENCES learning_chat_sessions(id, user_id),
  FOREIGN KEY (reply_to_message_id, session_id) REFERENCES learning_chat_messages(id, session_id),
  CHECK (role = 'user' OR client_request_id IS NULL),
  CHECK (role = 'assistant' OR (reply_to_message_id IS NULL AND model IS NULL AND prompt_tokens IS NULL AND completion_tokens IS NULL AND latency_ms IS NULL))
);

CREATE INDEX learning_chat_sessions_user_status
  ON learning_chat_sessions(user_id, status, last_message_at DESC, id DESC);

CREATE INDEX learning_chat_sessions_user_lang_active
  ON learning_chat_sessions(user_id, language_code, last_message_at DESC, id DESC)
  WHERE status = 'active';

CREATE INDEX learning_chat_messages_session_seq
  ON learning_chat_messages(session_id, sequence_no DESC);

CREATE INDEX learning_chat_messages_user_daily
  ON learning_chat_messages(user_id, created_at DESC)
  WHERE role = 'user';

CREATE UNIQUE INDEX learning_chat_messages_session_request_uidx
  ON learning_chat_messages(session_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
