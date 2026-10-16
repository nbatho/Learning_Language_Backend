import { getPool } from '../../database/pool.js';

export async function getProfile({ userId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT u.id, u.display_name AS "displayName", u.email,
    u.preferred_language AS "preferredLanguage", u.timezone,
    u.ui_locale AS "uiLocale", u.explanation_locale AS "explanationLocale",
    u.created_at AS "createdAt", u.updated_at AS "updatedAt",
    ARRAY(SELECT role FROM learning.learning_user_roles WHERE user_id = u.id ORDER BY role) AS roles
    FROM learning.learning_users u WHERE u.id = $1 AND u.status = 'active'`,
    [userId],
  );
  return rows[0];
}

export async function updateProfile(
  { userId, displayName, preferredLanguage, timezone, uiLocale, explanationLocale },
  db = getPool(),
) {
  await db.query(
    `UPDATE learning.learning_users SET
    display_name = COALESCE($2, display_name), preferred_language = COALESCE($3, preferred_language),
    timezone = COALESCE($4, timezone), ui_locale = COALESCE($5, ui_locale),
    explanation_locale = COALESCE($6, explanation_locale), updated_at = now()
    WHERE id = $1 AND status = 'active'`,
    [userId, displayName, preferredLanguage, timezone, uiLocale, explanationLocale],
  );
  return getProfile({ userId }, db);
}

export async function listRoles({ userId }, db = getPool()) {
  const { rows } = await db.query('SELECT role FROM learning.learning_user_roles WHERE user_id = $1 ORDER BY role', [
    userId,
  ]);
  return rows.map(({ role }) => role);
}

export async function assignRole({ userId, role }, db = getPool()) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_user_roles (user_id, role)
    VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING role`,
    [userId, role],
  );
  return rows.length > 0;
}

export async function revokeRole({ userId, role }, db = getPool()) {
  const { rows } = await db.query(
    'DELETE FROM learning.learning_user_roles WHERE user_id = $1 AND role = $2 RETURNING role',
    [userId, role],
  );
  return rows.length > 0;
}

export async function auditRole({ actorId, userId, role, action }, db = getPool()) {
  await db.query(
    `INSERT INTO learning.learning_audit_events (actor_id, action, entity_type, entity_id, metadata)
    VALUES ($1, $2, 'user', $3, $4::jsonb)`,
    [actorId, action, userId, JSON.stringify({ role })],
  );
}
