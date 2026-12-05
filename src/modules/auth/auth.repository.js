import { getPool } from '../../database/pool.js';

export async function lockIdentity({ subject }, db = getPool()) {
  await db.query('SELECT pg_advisory_xact_lock(16092026, hashtext($1))', [`google:${subject}`]);
}

export async function createOAuthRequest({ stateHash, nonce, codeVerifier, expiresAt }, db = getPool()) {
  await db.query('DELETE FROM learning.learning_oauth_requests WHERE expires_at <= now()');
  await db.query(
    `INSERT INTO learning.learning_oauth_requests (state_hash, nonce, code_verifier, expires_at)
    VALUES ($1, $2, $3, $4)`,
    [stateHash, nonce, codeVerifier, expiresAt],
  );
}

export async function consumeOAuthRequest({ stateHash }, db = getPool()) {
  const { rows } = await db.query(
    `DELETE FROM learning.learning_oauth_requests WHERE state_hash = $1
    AND expires_at > now() RETURNING nonce, code_verifier AS "codeVerifier"`,
    [stateHash],
  );
  return rows[0];
}

export async function findLocalUser({ email, lock = false }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.status, c.password_hash AS "passwordHash",
    c.email_verified_at AS "emailVerifiedAt"
    FROM learning.learning_users u JOIN learning.learning_local_credentials c ON c.user_id = u.id
    WHERE lower(u.email) = $1${lock ? ' FOR UPDATE OF c, u' : ''}`,
    [email],
  );
  return rows[0];
}

export async function findUserByIdentity({ subject }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT u.id, u.status FROM learning.learning_users u
    JOIN learning.learning_user_identities i ON i.user_id = u.id
    WHERE i.provider = 'google' AND i.subject = $1`,
    [subject],
  );
  return rows[0];
}

export async function findVerifiedLocalUserForGoogleLink({ email }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT u.id, u.status FROM learning.learning_users u
    JOIN learning.learning_local_credentials c ON c.user_id = u.id
    WHERE lower(u.email) = $1 AND c.email_verified_at IS NOT NULL
    FOR UPDATE OF u`,
    [email],
  );
  return rows[0];
}

export async function createUserProfile({ email, displayName }, db = getPool()) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_users (email, display_name)
    VALUES ($1, $2) RETURNING id, status`,
    [email, displayName],
  );
  await db.query("INSERT INTO learning.learning_user_roles (user_id, role) VALUES ($1, 'learner')", [rows[0].id]);
  return rows[0];
}

export async function createCredentials({ userId, passwordHash }, db = getPool()) {
  await db.query('INSERT INTO learning.learning_local_credentials (user_id, password_hash) VALUES ($1, $2)', [
    userId,
    passwordHash,
  ]);
}

export async function storeChallenge({ userId, kind, secretHash, expiresAt }, db = getPool()) {
  await db.query(
    `INSERT INTO learning.learning_auth_challenges (user_id, kind, secret_hash, expires_at)
    VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, kind) DO UPDATE SET secret_hash = $3,
    expires_at = $4, attempts = 0, consumed_at = NULL`,
    [userId, kind, secretHash, expiresAt],
  );
}

export async function findEmailChallenge({ email }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT c.user_id AS "userId", c.secret_hash AS "secretHash", c.attempts
    FROM learning.learning_auth_challenges c JOIN learning.learning_users u ON u.id = c.user_id
    WHERE lower(u.email) = $1 AND c.kind = 'email_verification' AND c.consumed_at IS NULL
    AND c.expires_at > now() AND c.attempts < 5 AND u.status = 'active' FOR UPDATE OF c`,
    [email],
  );
  return rows[0];
}

export async function failEmailChallenge({ userId }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_auth_challenges SET attempts = attempts + 1
    WHERE user_id = $1 AND kind = 'email_verification'`,
    [userId],
  );
}

export async function completeEmailVerification({ userId }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_auth_challenges SET consumed_at = now()
    WHERE user_id = $1 AND kind = 'email_verification'`,
    [userId],
  );
  await db.query(
    `UPDATE learning.learning_local_credentials SET email_verified_at = now(), updated_at = now()
    WHERE user_id = $1`,
    [userId],
  );
}

export async function consumePasswordReset({ secretHash }, db = getPool()) {
  const { rows } = await db.query(
    `UPDATE learning.learning_auth_challenges c SET consumed_at = now()
    FROM learning.learning_users u WHERE c.user_id = u.id AND c.kind = 'password_reset'
    AND c.secret_hash = $1 AND c.consumed_at IS NULL AND c.expires_at > now() AND u.status = 'active'
    RETURNING c.user_id AS "userId"`,
    [secretHash],
  );
  return rows[0];
}

export async function upgradePasswordHash({ userId, passwordHash }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_local_credentials SET password_hash = $2,
    updated_at = now() WHERE user_id = $1`,
    [userId, passwordHash],
  );
}

export async function updatePassword({ userId, passwordHash }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_local_credentials SET password_hash = $2,
    email_verified_at = COALESCE(email_verified_at, now()), updated_at = now() WHERE user_id = $1`,
    [userId, passwordHash],
  );
  await db.query(`UPDATE learning.learning_auth_challenges SET consumed_at = now() WHERE user_id = $1`, [userId]);
  await db.query(
    `UPDATE learning.learning_auth_sessions SET revoked_at = COALESCE(revoked_at, now())
    WHERE user_id = $1`,
    [userId],
  );
}

export async function linkIdentity({ userId, subject }, db = getPool()) {
  await db.query(
    `INSERT INTO learning.learning_user_identities (provider, subject, user_id)
    VALUES ('google', $1, $2)`,
    [subject, userId],
  );
}

export async function createSession({ userId, refreshHash, expiresAt }, db = getPool()) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_auth_sessions (user_id, refresh_hash, expires_at)
    VALUES ($1, $2, $3) RETURNING id`,
    [userId, refreshHash, expiresAt],
  );
  return rows[0];
}

export async function findRefreshSession({ refreshHash }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT s.id, s.user_id AS "userId"
    FROM learning.learning_auth_sessions s JOIN learning.learning_users u ON u.id = s.user_id
    WHERE s.refresh_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 'active'
    FOR UPDATE OF s`,
    [refreshHash],
  );
  return rows[0];
}

export async function rotateRefreshToken({ sessionId, refreshHash, oldRefreshHash }, db = getPool()) {
  await db.query(
    `INSERT INTO learning.learning_auth_refresh_history (refresh_hash, session_id)
    VALUES ($1, $2)`,
    [oldRefreshHash, sessionId],
  );
  await db.query('UPDATE learning.learning_auth_sessions SET refresh_hash = $2 WHERE id = $1', [
    sessionId,
    refreshHash,
  ]);
}

export async function revokeReplayedRefreshToken({ refreshHash }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_auth_sessions SET revoked_at = COALESCE(revoked_at, now())
    WHERE id IN (SELECT session_id FROM learning.learning_auth_refresh_history WHERE refresh_hash = $1)`,
    [refreshHash],
  );
}

export async function revokeSession({ sessionId, userId }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_auth_sessions SET revoked_at = COALESCE(revoked_at, now())
    WHERE id = $1 AND user_id = $2`,
    [sessionId, userId],
  );
}

export async function findActiveIdentity({ userId, sessionId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT u.id,
    ARRAY(SELECT role FROM learning.learning_user_roles WHERE user_id = u.id ORDER BY role) AS roles
    FROM learning.learning_users u JOIN learning.learning_auth_sessions s ON s.user_id = u.id
    WHERE u.id = $1 AND s.id = $2 AND u.status = 'active'
      AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [userId, sessionId],
  );
  return rows[0];
}

// Password hash of an active local account, locked until the transaction ends. Undefined for Google-only accounts.
export async function lockCredentials({ userId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT c.password_hash AS "passwordHash"
    FROM learning.learning_local_credentials c JOIN learning.learning_users u ON u.id = c.user_id
    WHERE c.user_id = $1 AND u.status = 'active' FOR UPDATE OF c`,
    [userId],
  );
  return rows[0];
}

// Changes the password of a signed-in user. Pending reset links stop working and every other session is revoked;
// the session that made the change stays signed in.
export async function changePassword({ userId, passwordHash, keepSessionId }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_local_credentials SET password_hash = $2, updated_at = now() WHERE user_id = $1`,
    [userId, passwordHash],
  );
  await db.query(
    `UPDATE learning.learning_auth_challenges SET consumed_at = now()
    WHERE user_id = $1 AND kind = 'password_reset' AND consumed_at IS NULL`,
    [userId],
  );
  await revokeUserSessions({ userId, exceptSessionId: keepSessionId }, db);
}

// Revokes every session of the user, or every session but `exceptSessionId`.
export async function revokeUserSessions({ userId, exceptSessionId = null }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_auth_sessions SET revoked_at = now()
    WHERE user_id = $1 AND revoked_at IS NULL AND id IS DISTINCT FROM $2::uuid`,
    [userId, exceptSessionId],
  );
}

// The active account row, locked so deletion cannot race with sign-in, linking or profile changes.
export async function lockActiveUser({ userId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT u.id,
      (SELECT i.subject FROM learning.learning_user_identities i
        WHERE i.user_id = u.id AND i.provider = 'google') AS "googleSubject"
    FROM learning.learning_users u WHERE u.id = $1 AND u.status = 'active' FOR UPDATE OF u`,
    [userId],
  );
  return rows[0];
}

// Account deletion: the profile row stays (learning records reference its id) but loses every personal field.
// Sign-in methods, pending codes and roles are removed and all sessions revoked; email and Google account
// can register again as a new, unrelated account.
export async function anonymizeUser({ userId }, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_users SET status = 'deleted', email = NULL, display_name = 'Deleted user',
      preferred_language = NULL,
      notification_preferences = notification_preferences || '{"enabled": false}'::jsonb,
      updated_at = now()
    WHERE id = $1`,
    [userId],
  );
  await db.query('DELETE FROM learning.learning_local_credentials WHERE user_id = $1', [userId]);
  await db.query('DELETE FROM learning.learning_user_identities WHERE user_id = $1', [userId]);
  await db.query('DELETE FROM learning.learning_auth_challenges WHERE user_id = $1', [userId]);
  await db.query('DELETE FROM learning.learning_user_roles WHERE user_id = $1', [userId]);
  await db.query(
    `UPDATE learning.learning_chat_sessions SET status = 'deleted', title = '', updated_at = now()
    WHERE user_id = $1 AND status <> 'deleted'`,
    [userId],
  );
  await revokeUserSessions({ userId }, db);
  await db.query(
    `INSERT INTO learning.learning_audit_events (actor_id, action, entity_type, entity_id)
    VALUES ($1, 'user.deleted', 'user', $1)`,
    [userId],
  );
}
