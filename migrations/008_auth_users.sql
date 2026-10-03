SET LOCAL search_path = learning, pg_catalog;

ALTER TABLE learning_users
  ADD COLUMN email text,
  ADD COLUMN preferred_language varchar(10) CHECK (preferred_language IN ('en', 'zh')),
  ADD COLUMN timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'
    CHECK (length(timezone) BETWEEN 1 AND 100);
CREATE UNIQUE INDEX learning_users_email_unique ON learning_users (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE learning_local_credentials (
  user_id uuid PRIMARY KEY REFERENCES learning_users(id),
  password_hash text NOT NULL,
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE learning_auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES learning_users(id),
  refresh_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_auth_sessions_user_id_idx ON learning_auth_sessions (user_id);
CREATE INDEX learning_auth_sessions_expiry_idx ON learning_auth_sessions (expires_at);

CREATE TABLE learning_auth_refresh_history (
  refresh_hash text PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES learning_auth_sessions(id) ON DELETE CASCADE,
  consumed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_auth_refresh_history_session_idx ON learning_auth_refresh_history (session_id);

CREATE TABLE learning_oauth_requests (
  state_hash text PRIMARY KEY,
  nonce text NOT NULL,
  code_verifier text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_oauth_requests_expiry_idx ON learning_oauth_requests (expires_at);
COMMENT ON TABLE learning_users IS 'Application profile. Local credentials and refresh sessions are private backend tables; Google identities use verified provider subjects.';

CREATE TABLE learning_auth_challenges (
  user_id uuid NOT NULL REFERENCES learning_users(id),
  kind text NOT NULL CHECK (kind IN ('email_verification', 'password_reset')),
  secret_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  consumed_at timestamptz,
  PRIMARY KEY (user_id, kind)
);
CREATE UNIQUE INDEX learning_auth_challenges_secret_unique ON learning_auth_challenges (kind, secret_hash);
