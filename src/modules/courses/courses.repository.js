import { getPool } from '../../database/pool.js';
import { FEATURE_CODES } from '../features/feature-catalog.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async listLanguages(params = {}) {
      const { rows } = await db.query(`SELECT code, name, capabilities->'features' AS capabilities
        FROM learning.learning_languages WHERE enabled = true AND code IN ('en', 'zh') ORDER BY code`);
      return rows.map((row) => ({ ...row, capabilities: Object.fromEntries(
        Object.entries(row.capabilities ?? {}).filter(([code, value]) => FEATURE_CODES.includes(code) && typeof value === 'boolean'),
      ) }));
    },
    async listCourses(params = {}) {
      const { rows } = await db.query(`SELECT c.id, c.language_code AS "languageCode", c.title,
        COALESCE(NULLIF(btrim(c.level_label), ''), 'IELTS ' || c.target_band::text, 'Chưa xác định') AS level,
        c.status, c.feature_flags AS "featureFlags"
        FROM learning.learning_courses c JOIN learning.learning_languages l ON l.code = c.language_code
        WHERE c.status = 'published' AND l.enabled = true AND l.code IN ('en', 'zh')
          AND ($1::text IS NULL OR c.language_code = $1)
          AND ($2::uuid IS NULL OR c.id > $2::uuid)
        ORDER BY c.id LIMIT $3`, [params.languageCode ?? null, params.cursor ?? null, params.limit]);
      return rows.map((row) => ({ ...row, featureFlags: Object.fromEntries(
        Object.entries(row.featureFlags).filter(([code, value]) => FEATURE_CODES.includes(code) && typeof value === 'boolean'),
      ) }));
    },
    async getCourse(params = {}) {
      const { rows } = await db.query(`SELECT c.id, c.language_code AS "languageCode", c.title,
        COALESCE(NULLIF(btrim(c.level_label), ''), 'IELTS ' || c.target_band::text, 'Chưa xác định') AS level,
        c.status, c.feature_flags AS "featureFlags"
        FROM learning.learning_courses c JOIN learning.learning_languages l ON l.code = c.language_code
        WHERE c.id = $1 AND c.status = 'published' AND l.enabled = true AND l.code IN ('en', 'zh')
        ${params.lockForEnrollment ? 'FOR SHARE OF c, l' : ''}`, [params.courseId]);
      const course = rows[0];
      if (!course) return undefined;
      return { ...course, featureFlags: Object.fromEntries(
        Object.entries(course.featureFlags).filter(([code, value]) => FEATURE_CODES.includes(code) && typeof value === 'boolean'),
      ) };
    },
    async listUnits(params = {}) {
      const { rows } = await db.query(`SELECT u.id, u.course_id AS "courseId", u.title, u.position AS "order"
        FROM learning.learning_units u
        JOIN learning.learning_courses c ON c.id = u.course_id
        JOIN learning.learning_languages l ON l.code = c.language_code
        WHERE u.course_id = $1 AND c.status = 'published' AND l.enabled = true AND l.code IN ('en', 'zh')
        ORDER BY u.position`, [params.courseId]);
      return rows;
    },
    async enrollCourse(params = {}) {
      await db.query(`INSERT INTO learning.learning_enrollments (user_id, course_id)
        VALUES ($1, $2) ON CONFLICT (user_id, course_id) DO NOTHING`, [params.userId, params.courseId]);
      const { rows } = await db.query(`SELECT course_id AS "courseId", joined_at AS "enrolledAt", 'enrolled' AS status
        FROM learning.learning_enrollments WHERE user_id = $1 AND course_id = $2`, [params.userId, params.courseId]);
      return rows[0];
    },
    async listEnrollments(params = {}) {
      const { rows } = await db.query(`SELECT c.id, c.language_code AS "languageCode", c.title,
        COALESCE(NULLIF(btrim(c.level_label), ''), 'IELTS ' || c.target_band::text, 'Chưa xác định') AS level,
        c.status, c.feature_flags AS "featureFlags"
        FROM learning.learning_enrollments e JOIN learning.learning_courses c ON c.id = e.course_id
        JOIN learning.learning_languages l ON l.code = c.language_code
        WHERE e.user_id = $1 AND c.status = 'published' AND l.enabled = true AND l.code IN ('en', 'zh')
        ORDER BY e.joined_at DESC, c.id`, [params.userId]);
      return rows.map((row) => ({ ...row, featureFlags: Object.fromEntries(
        Object.entries(row.featureFlags).filter(([code, value]) => FEATURE_CODES.includes(code) && typeof value === 'boolean'),
      ) }));
    },
  };
}
