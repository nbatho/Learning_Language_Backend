import { getPool } from '../../database/pool.js';
import { FEATURE_CODES } from '../features/feature-catalog.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

// Course DTO columns on alias `c` (learning_courses).
const COURSE_COLUMNS = `c.id, c.language_code AS "languageCode", c.title,
  COALESCE(NULLIF(btrim(c.level_label), ''), 'IELTS ' || c.target_band::text, 'Chưa xác định') AS level,
  c.status, c.feature_flags AS "featureFlags"`;

// Learners only see published courses of enabled en/zh languages (alias `l` = learning_languages).
const VISIBLE_COURSE = `c.status = 'published' AND l.enabled = true AND l.code IN ('en', 'zh')`;

export async function listLanguages(params = {}, db = getPool()) {
  const { rows } = await db.query(`SELECT code, name, capabilities->'features' AS capabilities
    FROM learning.learning_languages WHERE enabled = true AND code IN ('en', 'zh') ORDER BY code`);
  return rows.map((row) => ({ ...row, capabilities: knownFeatures(row.capabilities ?? {}) }));
}

export async function listCourses(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${COURSE_COLUMNS}
    FROM learning.learning_courses c JOIN learning.learning_languages l ON l.code = c.language_code
    WHERE ${VISIBLE_COURSE}
      AND ($1::text IS NULL OR c.language_code = $1)
      AND ($2::uuid IS NULL OR c.id > $2::uuid)
    ORDER BY c.id LIMIT $3`,
    [params.languageCode ?? null, params.cursor ?? null, params.limit],
  );
  return rows.map(toCourse);
}

export async function getCourse(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${COURSE_COLUMNS}
    FROM learning.learning_courses c JOIN learning.learning_languages l ON l.code = c.language_code
    WHERE c.id = $1 AND ${VISIBLE_COURSE}
    ${params.lockForEnrollment ? 'FOR SHARE OF c, l' : ''}`,
    [params.courseId],
  );
  return rows[0] && toCourse(rows[0]);
}

export async function listUnits(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `SELECT u.id, u.course_id AS "courseId", u.title, u.position AS "order"
    FROM learning.learning_units u
    JOIN learning.learning_courses c ON c.id = u.course_id
    JOIN learning.learning_languages l ON l.code = c.language_code
    LEFT JOIN learning.learning_content_imports i ON i.id = u.import_id
    WHERE u.course_id = $1 AND ${VISIBLE_COURSE}
      AND (u.import_id IS NULL OR i.status = 'approved')
    ORDER BY u.position`,
    [params.courseId],
  );
  return rows;
}

export async function enrollCourse(params = {}, db = getPool()) {
  await db.query(
    `INSERT INTO learning.learning_enrollments (user_id, course_id)
    VALUES ($1, $2) ON CONFLICT (user_id, course_id) DO NOTHING`,
    [params.userId, params.courseId],
  );
  const { rows } = await db.query(
    `SELECT course_id AS "courseId", joined_at AS "enrolledAt", 'enrolled' AS status
    FROM learning.learning_enrollments WHERE user_id = $1 AND course_id = $2`,
    [params.userId, params.courseId],
  );
  return rows[0];
}

export async function listEnrollments(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${COURSE_COLUMNS}
    FROM learning.learning_enrollments e JOIN learning.learning_courses c ON c.id = e.course_id
    JOIN learning.learning_languages l ON l.code = c.language_code
    WHERE e.user_id = $1 AND ${VISIBLE_COURSE}
    ORDER BY e.joined_at DESC, c.id`,
    [params.userId],
  );
  return rows.map(toCourse);
}

const toCourse = (row) => ({ ...row, featureFlags: knownFeatures(row.featureFlags) });

// Drops unknown codes and non-boolean values stored in JSON flags.
function knownFeatures(flags) {
  return Object.fromEntries(
    Object.entries(flags).filter(([code, value]) => FEATURE_CODES.includes(code) && typeof value === 'boolean'),
  );
}
