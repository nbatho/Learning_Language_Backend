import { getPool } from '../../database/pool.js';

export function createRepository(db = getPool()) {
  return {
    async lockIdentity({ subject }) {
      await db.query('SELECT pg_advisory_xact_lock(16092026, hashtext($1))', [`google:${subject}`]);
    },
    async createOAuthRequest({ stateHash, nonce, codeVerifier, expiresAt }) {
      await db.query('DELETE FROM learning.learning_oauth_requests WHERE expires_at <= now()');
      await db.query(`INSERT INTO learning.learning_oauth_requests (state_hash, nonce, code_verifier, expires_at)
        VALUES ($1, $2, $3, $4)`, [stateHash, nonce, codeVerifier, expiresAt]);
    },
    async consumeOAuthRequest({ stateHash }) {
      const { rows } = await db.query(`DELETE FROM learning.learning_oauth_requests WHERE state_hash = $1
        AND expires_at > now() RETURNING nonce, code_verifier AS "codeVerifier"`, [stateHash]);
      return rows[0];
    },
    async findLocalUser({ email, lock = false }) {
      const { rows } = await db.query(`SELECT u.id, u.email, u.status, c.password_hash AS "passwordHash",
        c.email_verified_at AS "emailVerifiedAt"
        FROM learning.learning_users u JOIN learning.learning_local_credentials c ON c.user_id = u.id
        WHERE lower(u.email) = $1${lock ? ' FOR UPDATE OF c, u' : ''}`, [email]);
      return rows[0];
    },
    async findUserByIdentity({ subject }) {
      const { rows } = await db.query(`SELECT u.id, u.status FROM learning.learning_users u
        JOIN learning.learning_user_identities i ON i.user_id = u.id
        WHERE i.provider = 'google' AND i.subject = $1`, [subject]);
      return rows[0];
    },
    async createUserProfile({ email, displayName }) {
      const { rows } = await db.query(`INSERT INTO learning.learning_users (email, display_name)
        VALUES ($1, $2) RETURNING id, status`, [email, displayName]);
      await db.query("INSERT INTO learning.learning_user_roles (user_id, role) VALUES ($1, 'learner')", [rows[0].id]);
      return rows[0];
    },
    async createCredentials({ userId, passwordHash }) {
      await db.query('INSERT INTO learning.learning_local_credentials (user_id, password_hash) VALUES ($1, $2)', [userId, passwordHash]);
    },
    async storeChallenge({ userId, kind, secretHash, expiresAt }) {
      await db.query(`INSERT INTO learning.learning_auth_challenges (user_id, kind, secret_hash, expires_at)
        VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, kind) DO UPDATE SET secret_hash = $3,
        expires_at = $4, attempts = 0, consumed_at = NULL`, [userId, kind, secretHash, expiresAt]);
    },
    async findEmailChallenge({ email }) {
      const { rows } = await db.query(`SELECT c.user_id AS "userId", c.secret_hash AS "secretHash", c.attempts
        FROM learning.learning_auth_challenges c JOIN learning.learning_users u ON u.id = c.user_id
        WHERE lower(u.email) = $1 AND c.kind = 'email_verification' AND c.consumed_at IS NULL
        AND c.expires_at > now() AND c.attempts < 5 AND u.status = 'active' FOR UPDATE OF c`, [email]);
      return rows[0];
    },
    async failEmailChallenge({ userId }) {
      await db.query(`UPDATE learning.learning_auth_challenges SET attempts = attempts + 1
        WHERE user_id = $1 AND kind = 'email_verification'`, [userId]);
    },
    async completeEmailVerification({ userId }) {
      await db.query(`UPDATE learning.learning_auth_challenges SET consumed_at = now()
        WHERE user_id = $1 AND kind = 'email_verification'`, [userId]);
      await db.query(`UPDATE learning.learning_local_credentials SET email_verified_at = now(), updated_at = now()
        WHERE user_id = $1`, [userId]);
    },
    async consumePasswordReset({ secretHash }) {
      const { rows } = await db.query(`UPDATE learning.learning_auth_challenges c SET consumed_at = now()
        FROM learning.learning_users u WHERE c.user_id = u.id AND c.kind = 'password_reset'
        AND c.secret_hash = $1 AND c.consumed_at IS NULL AND c.expires_at > now() AND u.status = 'active'
        RETURNING c.user_id AS "userId"`, [secretHash]);
      return rows[0];
    },
    async upgradePasswordHash({ userId, passwordHash }) {
      await db.query(`UPDATE learning.learning_local_credentials SET password_hash = $2,
        updated_at = now() WHERE user_id = $1`, [userId, passwordHash]);
    },
    async updatePassword({ userId, passwordHash }) {
      await db.query(`UPDATE learning.learning_local_credentials SET password_hash = $2,
        email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE user_id = $1`, [userId, passwordHash]);
      await db.query(`UPDATE learning.learning_auth_challenges SET consumed_at = now() WHERE user_id = $1`, [userId]);
      await db.query(`UPDATE learning.learning_auth_sessions SET revoked_at = COALESCE(revoked_at, now())
        WHERE user_id = $1`, [userId]);
    },
    async linkIdentity({ userId, subject }) {
      await db.query(`INSERT INTO learning.learning_user_identities (provider, subject, user_id)
        VALUES ('google', $1, $2)`, [subject, userId]);
    },
    async createSession({ userId, refreshHash, expiresAt }) {
      const { rows } = await db.query(`INSERT INTO learning.learning_auth_sessions (user_id, refresh_hash, expires_at)
        VALUES ($1, $2, $3) RETURNING id`, [userId, refreshHash, expiresAt]);
      return rows[0];
    },
    async findRefreshSession({ refreshHash }) {
      const { rows } = await db.query(`SELECT s.id, s.user_id AS "userId"
        FROM learning.learning_auth_sessions s JOIN learning.learning_users u ON u.id = s.user_id
        WHERE s.refresh_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 'active'
        FOR UPDATE OF s`, [refreshHash]);
      return rows[0];
    },
    async rotateRefreshToken({ sessionId, refreshHash, oldRefreshHash }) {
      await db.query(`INSERT INTO learning.learning_auth_refresh_history (refresh_hash, session_id)
        VALUES ($1, $2)`, [oldRefreshHash, sessionId]);
      await db.query('UPDATE learning.learning_auth_sessions SET refresh_hash = $2 WHERE id = $1', [sessionId, refreshHash]);
    },
    async revokeReplayedRefreshToken({ refreshHash }) {
      await db.query(`UPDATE learning.learning_auth_sessions SET revoked_at = COALESCE(revoked_at, now())
        WHERE id IN (SELECT session_id FROM learning.learning_auth_refresh_history WHERE refresh_hash = $1)`, [refreshHash]);
    },
    async revokeSession({ sessionId, userId }) {
      await db.query(`UPDATE learning.learning_auth_sessions SET revoked_at = COALESCE(revoked_at, now())
        WHERE id = $1 AND user_id = $2`, [sessionId, userId]);
    },
    async findActiveIdentity({ userId, sessionId }) {
      const { rows } = await db.query(`SELECT u.id,
        ARRAY(SELECT role FROM learning.learning_user_roles WHERE user_id = u.id ORDER BY role) AS roles
        FROM learning.learning_users u JOIN learning.learning_auth_sessions s ON s.user_id = u.id
        WHERE u.id = $1 AND s.id = $2 AND u.status = 'active'
          AND s.revoked_at IS NULL AND s.expires_at > now()`, [userId, sessionId]);
      return rows[0];
    },
  };
}
