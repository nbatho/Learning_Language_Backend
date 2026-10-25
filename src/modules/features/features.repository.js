import { getPool } from '../../database/pool.js';

export async function getVisibleCourse({ courseId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT c.feature_flags AS "featureFlags", l.capabilities
    FROM learning.learning_courses c JOIN learning.learning_languages l ON l.code = c.language_code
    WHERE c.id = $1 AND c.status = 'published' AND l.enabled = true AND l.code IN ('en', 'zh')`,
    [courseId],
  );
  return rows[0];
}

export async function mergeLanguageFeatures({ languageCode, features }, db = getPool()) {
  const { rows } = await db.query(
    `UPDATE learning.learning_languages
    SET capabilities = jsonb_set(
      capabilities,
      '{features}',
      CASE WHEN jsonb_typeof(capabilities->'features') = 'object' THEN capabilities->'features' ELSE '{}'::jsonb END
        || $2::jsonb,
      true)
    WHERE code = $1
    RETURNING capabilities->'features' AS features`,
    [languageCode, JSON.stringify(features)],
  );
  return rows[0]?.features;
}

export async function mergeCourseFeatures({ courseId, features }, db = getPool()) {
  const { rows } = await db.query(
    `UPDATE learning.learning_courses SET feature_flags = feature_flags || $2::jsonb
    WHERE id = $1
    RETURNING feature_flags AS features`,
    [courseId, JSON.stringify(features)],
  );
  return rows[0]?.features;
}
