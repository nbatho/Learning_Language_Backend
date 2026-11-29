import { getPool } from '../../database/pool.js';

// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

// Dùng chung truy vấn cho hai kỹ năng; lọc bài bị khóa trước khi phân trang.
export async function listWritingPrompts(params = {}, db = getPool()) {
  const course = await findPromptCourse(params, db);
  if (!course) return { course, prompts: [] };
  const prompts = await findOpenPrompts(
    { ...params, skill: params.skill ?? 'writing', locale: course.locale ?? 'vi' },
    db,
  );
  return { course, prompts };
}

export async function listSpeakingPrompts(params = {}, db = getPool()) {
  return listWritingPrompts({ ...params, skill: 'speaking' }, db);
}

export async function startPracticeSession(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_practice_sessions
    (user_id, course_id, lesson_id, content_version, client_request_id, payload_hash)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [params.userId, params.courseId, params.lessonId, params.contentVersion, params.requestId, params.payloadHash],
  );
  // Trigger của database tự chụp toàn bộ exercise IDs, không lấy từ client.
  return getPracticeSession({ sessionId: rows[0].id, userId: params.userId }, db);
}

// Theo sessionId, hoặc phiên đang mở của lessonId (khi đó khóa để mở phiên an toàn).
export async function getPracticeSession(params = {}, db = getPool()) {
  if (params.lessonId) await lockForNewSession(params, db);
  const { rows } = await db.query(
    `SELECT s.id, s.lesson_id AS "lessonId", s.content_version AS "contentVersion",
    s.status, s.exercise_ids AS "exerciseIds", cardinality(s.exercise_ids) AS "totalCount",
    ARRAY(SELECT a.exercise_id FROM learning.learning_practice_answers a
      WHERE a.session_id=s.id AND a.retry_of_answer_id IS NULL ORDER BY a.answered_at, a.id) AS "answeredExerciseIds",
    coalesce((SELECT jsonb_object_agg(a.exercise_id, a.id)
      FROM learning.learning_practice_answers a
      WHERE a.session_id=s.id AND NOT EXISTS (
        SELECT 1 FROM learning.learning_practice_answers retry WHERE retry.retry_of_answer_id = a.id
      )), '{}'::jsonb) AS "latestAnswerIds",
    (SELECT count(*)::int FROM learning.learning_practice_answers a
      WHERE a.session_id=s.id AND a.retry_of_answer_id IS NULL AND a.is_correct) AS "correctCount"
    FROM learning.learning_practice_sessions s WHERE s.user_id=$1
      AND (($2::uuid IS NOT NULL AND s.id=$2) OR
        ($2::uuid IS NULL AND s.lesson_id=$3 AND s.status='in_progress'))
    ${params.lock ? 'FOR UPDATE OF s' : ''}`,
    [params.userId, params.sessionId ?? null, params.lessonId ?? null],
  );
  return rows[0];
}

export async function abandonPracticeSession(params = {}, db = getPool()) {
  await db.query(
    `UPDATE learning.learning_practice_sessions SET status='abandoned'
    WHERE id=$1 AND user_id=$2 AND status='in_progress'`,
    [params.sessionId, params.userId],
  );
  return getPracticeSession(params, db);
}

export async function recordSelfPractice(params = {}, db = getPool()) {
  const { rows } = await db.query(
    `INSERT INTO learning.learning_activities
    (user_id, course_id, lesson_id, exercise_id, kind, source_id, client_request_id, metadata, occurred_at)
    VALUES ($1, $2, $3, $4, 'self_practice', $5, $5, $6::jsonb, $7)
    RETURNING id, 'recorded' AS status`,
    [
      params.userId,
      params.courseId,
      params.lessonId,
      params.promptId,
      params.requestId,
      JSON.stringify({ skill: params.skill, durationSeconds: params.durationSeconds }),
      params.practicedAt,
    ],
  );
  return rows[0];
}

// Published course with what the service needs to check enrollment and features.
async function findPromptCourse({ courseId, userId }, db) {
  const { rows } = await db.query(
    `SELECT c.id, c.feature_flags AS "featureFlags", lang.capabilities,
    u.explanation_locale AS locale, u.status AS "userStatus",
    EXISTS(SELECT 1 FROM learning.learning_enrollments n WHERE n.course_id=c.id AND n.user_id=$2) AS enrolled
    FROM learning.learning_courses c JOIN learning.learning_languages lang ON lang.code=c.language_code
    LEFT JOIN learning.learning_users u ON u.id=$2
    WHERE c.id=$1 AND c.status='published' AND lang.enabled AND lang.code IN ('en','zh')`,
    [courseId, userId],
  );
  return rows[0];
}

// Prompts of unlocked, published lessons; guidance in the learner's locale when present.
async function findOpenPrompts({ courseId, userId, skill, cursor = null, locale, limit }, db) {
  const { rows } = await db.query(
    `SELECT e.id, e.lesson_id AS "lessonId", e.skill, e.prompt,
    coalesce(e.guidance->>$5, e.guidance->>'vi', e.guidance->>'en', e.guidance->>'zh') AS guidance
    FROM learning.learning_exercises e JOIN learning.learning_lessons l ON l.id=e.lesson_id
    WHERE l.course_id=$1 AND l.status='published' AND l.purpose<>'assessment_bank'
      AND e.type=$3 AND e.skill=$3 AND ($4::uuid IS NULL OR e.id>$4)
      AND NOT EXISTS(SELECT 1 FROM learning.learning_lesson_prerequisites p
        LEFT JOIN learning.learning_lesson_progress progress ON progress.lesson_id=p.prerequisite_id AND progress.user_id=$2
        WHERE p.lesson_id=l.id AND progress.completed_at IS NULL)
    ORDER BY e.id LIMIT $6`,
    [courseId, userId, skill, cursor, locale, limit],
  );
  return rows.map(({ guidance, ...prompt }) => ({
    ...prompt,
    ...(typeof guidance === 'string' && guidance.length ? { guidance } : {}),
  }));
}

// Khóa người học để hai request mở phiên đồng thời không tạo hai phiên.
async function lockForNewSession({ userId, lessonId }, db) {
  await db.query('SELECT id FROM learning.learning_users WHERE id=$1 FOR NO KEY UPDATE', [userId]);
  await db.query(
    `SELECT c.id FROM learning.learning_courses c
    JOIN learning.learning_lessons l ON l.course_id=c.id
    JOIN learning.learning_languages lang ON lang.code=c.language_code
    WHERE l.id=$1 FOR SHARE OF c, lang`,
    [lessonId],
  );
}
