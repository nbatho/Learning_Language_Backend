import { getPool } from '../../database/pool.js';

const VISIBLE_LANGUAGE = `l.enabled = true AND l.code IN ('en', 'zh')
  AND l.capabilities->'features'->'grammar' = 'true'::jsonb`;

const POINT_COLUMNS = `g.id, g.language_code AS "languageCode", g.title, g.difficulty AS level, g.explanation, g.examples`;

const EXERCISE_COLUMNS = `e.id, e.lesson_id AS "lessonId", e.type, e.skill, e.prompt, e.options, e.guidance`;

const ACCESSIBLE_EXERCISE = `JOIN learning.learning_lessons ls ON ls.id = e.lesson_id
  JOIN learning.learning_courses c ON c.id = e.course_id
  JOIN learning.learning_languages l ON l.code = e.language_code
  JOIN learning.learning_enrollments n ON n.course_id = e.course_id AND n.user_id = $1`;

const ACCESSIBLE_WHERE = `ls.status = 'published' AND ls.purpose <> 'assessment_bank' AND c.status = 'published'
  AND ${VISIBLE_LANGUAGE}
  AND COALESCE(c.feature_flags->'grammar', 'true'::jsonb) = 'true'::jsonb
  AND e.skill IN ('listening', 'reading', 'writing', 'speaking', 'vocabulary', 'grammar')
  AND l.capabilities->'features'->e.skill = 'true'::jsonb
  AND COALESCE(c.feature_flags->e.skill, 'true'::jsonb) = 'true'::jsonb
  AND NOT EXISTS (SELECT 1 FROM learning.learning_lesson_prerequisites p
    LEFT JOIN learning.learning_lesson_progress pr ON pr.lesson_id = p.prerequisite_id AND pr.user_id = $1
    WHERE p.lesson_id = ls.id AND pr.completed_at IS NULL)`;

export async function isGrammarEnabled({ languageCode }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT 1 FROM learning.learning_languages l WHERE l.code = $1 AND ${VISIBLE_LANGUAGE}`,
    [languageCode],
  );
  return rows.length > 0;
}

export async function listGrammarPoints({ languageCode, level, cursor, limit }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${POINT_COLUMNS}
    FROM learning.learning_grammar_points g JOIN learning.learning_languages l ON l.code = g.language_code
    JOIN learning.learning_content_imports ci ON ci.id = g.import_id AND ci.status = 'approved'
    WHERE g.language_code = $1 AND ${VISIBLE_LANGUAGE}
      AND ($2::text IS NULL OR g.difficulty = $2)
      AND ($3::uuid IS NULL OR g.id > $3::uuid)
    ORDER BY g.id LIMIT $4`,
    [languageCode, level ?? null, cursor, limit],
  );
  return rows.map(toGrammarPoint);
}

export async function getGrammarPoint({ grammarPointId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${POINT_COLUMNS}
    FROM learning.learning_grammar_points g JOIN learning.learning_languages l ON l.code = g.language_code
    JOIN learning.learning_content_imports ci ON ci.id = g.import_id AND ci.status = 'approved'
    WHERE g.id = $1 AND ${VISIBLE_LANGUAGE}`,
    [grammarPointId],
  );
  return rows[0] && toGrammarPoint(rows[0]);
}

export async function listGrammarExercises({ userId, grammarPointId }, db = getPool()) {
  const { rows } = await db.query(
    `SELECT ${EXERCISE_COLUMNS}
    FROM learning.learning_exercises e ${ACCESSIBLE_EXERCISE}
    WHERE e.grammar_point_id = $2 AND ${ACCESSIBLE_WHERE}
    ORDER BY e.course_id, ls.position, e.position, e.id`,
    [userId, grammarPointId],
  );
  return rows;
}

export async function listIncorrectGrammarExercises({ userId, languageCode, cursor, limit }, db = getPool()) {
  const { rows } = await db.query(
    `WITH latest AS (
      SELECT DISTINCT ON (a.exercise_id) a.exercise_id, a.is_correct
      FROM learning.learning_practice_answers a
      JOIN learning.learning_practice_sessions s ON s.id = a.session_id
      WHERE s.user_id = $1
      ORDER BY a.exercise_id, a.answered_at DESC, a.id DESC
    )
    SELECT ${EXERCISE_COLUMNS}
    FROM latest JOIN learning.learning_exercises e ON e.id = latest.exercise_id ${ACCESSIBLE_EXERCISE}
    WHERE latest.is_correct = false AND e.grammar_point_id IS NOT NULL AND e.language_code = $2
      AND ($3::uuid IS NULL OR e.id > $3::uuid) AND ${ACCESSIBLE_WHERE}
    ORDER BY e.id LIMIT $4`,
    [userId, languageCode, cursor, limit],
  );
  return rows;
}

function toGrammarPoint(row) {
  return {
    ...row,
    examples: row.examples.filter((example) => typeof example === 'string' && example.trim() && example.length <= 2000),
  };
}
