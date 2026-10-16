import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

export async function listLessons(params = {}, db = getPool()) {
  const { courseId, unitId = null, cursor = null, limit = 20 } = params;
  const { rows } = await db.query(
    `SELECT l.id, l.course_id AS "courseId", l.unit_id AS "unitId",
    l.title, l.revision AS "contentVersion", l.status
    FROM learning.learning_lessons l JOIN learning.learning_units u ON u.id = l.unit_id
    JOIN learning.learning_courses c ON c.id = l.course_id
    JOIN learning.learning_languages lang ON lang.code = l.language_code
    WHERE l.course_id = $1 AND ($2::uuid IS NULL OR l.unit_id = $2)
      AND l.status = 'published' AND l.purpose <> 'assessment_bank'
      AND c.status = 'published' AND lang.enabled AND lang.code IN ('en', 'zh')
      AND ($3::uuid IS NULL OR (u.position, l.position, l.id) > (
        SELECT cu.position, cl.position, cl.id FROM learning.learning_lessons cl
        JOIN learning.learning_units cu ON cu.id = cl.unit_id
        WHERE cl.id = $3 AND cl.course_id = $1 AND ($2::uuid IS NULL OR cl.unit_id = $2)
          AND cl.status = 'published' AND cl.purpose <> 'assessment_bank'))
    ORDER BY u.position, l.position, l.id LIMIT $4`,
    [courseId, unitId, cursor, limit],
  );
  return rows;
}

// With `lock`, also locks the lesson for publication (see lockForPublication).
export async function getLesson(params = {}, db = getPool()) {
  if (params.lock) await lockForPublication(params.lessonId, db);
  // Read after acquiring locks, so publication sees any child edits that just committed.
  const { rows } = await db.query(
    `SELECT l.id, l.course_id AS "courseId", l.unit_id AS "unitId",
    l.title, l.revision AS "contentVersion", l.status, l.content, l.skill, l.stable_key AS "stableKey",
    l.supersedes_id AS "supersedesId", c.status AS "courseStatus", c.feature_flags AS "featureFlags",
    lang.code AS "languageCode", lang.enabled AS "languageEnabled", lang.capabilities,
    i.status AS "importStatus",
    (SELECT jsonb_build_object('courseId', previous.course_id, 'stableKey', previous.stable_key,
      'contentVersion', previous.revision, 'publishedAt', previous.published_at)
      FROM learning.learning_lessons previous WHERE previous.id = l.supersedes_id) AS previous,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('type', e.type, 'skill', e.skill,
      'stimulusId', e.stimulus_id, 'hasKey', k.exercise_id IS NOT NULL) ORDER BY e.position), '[]'::jsonb)
      FROM learning.learning_exercises e LEFT JOIN learning.learning_exercise_keys k ON k.exercise_id = e.id
      WHERE e.lesson_id = l.id) AS exercises
    FROM learning.learning_lessons l JOIN learning.learning_courses c ON c.id = l.course_id
    JOIN learning.learning_languages lang ON lang.code = l.language_code
    JOIN learning.learning_content_imports i ON i.id = l.import_id WHERE l.id = $1`,
    [params.lessonId],
  );
  return rows[0];
}

export async function checkLessonAccess(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `SELECT l.id, l.revision AS "contentVersion", l.status, l.purpose, l.skill,
    c.status AS "courseStatus", c.feature_flags AS "featureFlags", lang.code AS "languageCode",
    lang.enabled AS "languageEnabled", lang.capabilities, u.status AS "userStatus",
    EXISTS (SELECT 1 FROM learning.learning_enrollments n
      WHERE n.user_id = $2 AND n.course_id = l.course_id) AS enrolled,
    NOT EXISTS (SELECT 1 FROM learning.learning_lesson_prerequisites p
      LEFT JOIN learning.learning_lesson_progress progress
        ON progress.lesson_id = p.prerequisite_id AND progress.user_id = $2
      WHERE p.lesson_id = l.id AND progress.completed_at IS NULL) AS "prerequisitesCompleted",
    ARRAY(SELECT DISTINCT e.skill FROM learning.learning_exercises e WHERE e.lesson_id = l.id) AS "exerciseSkills"
    FROM learning.learning_lessons l JOIN learning.learning_courses c ON c.id = l.course_id
    JOIN learning.learning_languages lang ON lang.code = l.language_code
    LEFT JOIN learning.learning_users u ON u.id = $2 WHERE l.id = $1`,
    [params.lessonId, params.userId],
  );
  return rows[0];
}

export async function publishLesson(params = {}, db = getPool()) {
  // The service validates and locks the draft before these writes.
  if (params.supersedesId) {
    await db.query(
      `UPDATE learning.learning_lessons SET status = 'archived'
      WHERE id = $1 AND status = 'published'`,
      [params.supersedesId],
    );
  }
  const { rows } = await db.query(
    `UPDATE learning.learning_lessons
    SET status = 'published', published_at = now()
    WHERE id = $1 AND revision = $2 AND status = 'draft'
    RETURNING id, course_id AS "courseId", unit_id AS "unitId", title,
      revision AS "contentVersion", status, content`,
    [params.lessonId, params.expectedVersion],
  );
  return rows[0];
}

// Lock the course first so competing revision publications use the same lock order.
async function lockForPublication(lessonId, db) {
  await db.query(
    `SELECT c.id FROM learning.learning_courses c
    JOIN learning.learning_lessons l ON l.course_id = c.id
    JOIN learning.learning_languages lang ON lang.code = l.language_code
    WHERE l.id = $1 FOR NO KEY UPDATE OF c FOR SHARE OF lang`,
    [lessonId],
  );
  await db.query(
    `SELECT l.id FROM learning.learning_lessons l
    JOIN learning.learning_content_imports i ON i.id = l.import_id
    WHERE l.id = $1 FOR UPDATE OF l FOR SHARE OF i`,
    [lessonId],
  );
}
