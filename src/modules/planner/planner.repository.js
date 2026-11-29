import { getPool } from '../../database/pool.js';

// Bind queries to the transaction client from the service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
// Locks use FOR NO KEY UPDATE in the order user → enrollment → plan → task: planner writes of one
// learner run one at a time, while foreign-key checks of other modules on those rows are not blocked.
const PLAN_COLUMNS = `p.id, p.course_id AS "courseId", p.status, p.timezone,
  p.assessment_cycle AS "assessmentCycle",
  p.goal->'weeklyMinutes' AS "weeklyMinutes", to_char(p.target_date, 'YYYY-MM-DD') AS "targetDate",
  p.availability, p.version, p.confirmed_at AS "confirmedAt",
  (SELECT jsonb_build_object(
    'totalTasks', count(*) FILTER (WHERE status <> 'cancelled'),
    'completedTasks', count(*) FILTER (WHERE status = 'completed'),
    'scheduledTasks', count(*) FILTER (WHERE status = 'scheduled'),
    'missedTasks', count(*) FILTER (WHERE status = 'missed'),
    'skippedTasks', count(*) FILTER (WHERE status = 'skipped'),
    'percent', coalesce(round(100.0 * count(*) FILTER (WHERE status = 'completed') /
      nullif(count(*) FILTER (WHERE status <> 'cancelled'), 0), 2), 0))
    FROM learning.learning_plan_tasks WHERE plan_id = p.id AND user_id = p.user_id) AS progress`;
// Current plan first: active, paused, draft, then history; newest and id break ties.
const PLAN_ORDER = `CASE p.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END,
  p.created_at DESC, p.id DESC`;
const OPEN_STATUSES = ['draft', 'active', 'paused'];
// Titles come only from approved, non-draft content; otherwise a neutral label is shown.
const TASK_TITLE = `left(CASE t.kind WHEN 'lesson' THEN coalesce(l.title, 'Bài học')
WHEN 'assessment' THEN coalesce(a.title, 'Bài kiểm tra')
WHEN 'pronunciation' THEN 'Luyện phát âm' ELSE 'Ôn tập từ vựng' END, 200)`;
const TASK_COLUMNS = `t.id, t.plan_id AS "planId", t.kind, t.lesson_id AS "lessonId",
  t.assessment_id AS "assessmentId", t.pronunciation_task_id AS "pronunciationTaskId",
  t.estimated_minutes AS "estimatedMinutes", ${TASK_TITLE} AS title,
  t.scheduled_at AS "startsAt", t.due_at AS "endsAt", t.status, t.schedule_version AS "scheduleVersion"`;
// One-to-one joins on primary keys: a task never turns into several rows.
const TASK_TITLES = `LEFT JOIN learning.learning_lessons l ON l.id = t.lesson_id AND l.status <> 'draft'
AND EXISTS (SELECT 1 FROM learning.learning_content_imports i WHERE i.id = l.import_id AND i.status = 'approved')
  LEFT JOIN learning.learning_assessments a ON a.id = t.assessment_id AND a.status <> 'draft'
AND EXISTS (SELECT 1 FROM learning.learning_content_imports i WHERE i.id = a.import_id AND i.status = 'approved')`;
// What the service checks before moving a task, with the scheduling inputs of its plan.
const TASK_STATE = `SELECT t.id, t.plan_id AS "planId", t.course_id AS "courseId", t.kind, t.status,
t.estimated_minutes AS "estimatedMinutes", t.schedule_version AS "scheduleVersion", t.scheduled_at AS "startsAt",
p.status AS "planStatus", p.timezone, p.availability, p.goal->'weeklyMinutes' AS "weeklyMinutes",
to_char(p.target_date, 'YYYY-MM-DD') AS "targetDate"
  FROM learning.learning_plan_tasks t
  JOIN learning.learning_study_plans p ON p.id = t.plan_id AND p.user_id = t.user_id
  WHERE t.id = $1 AND t.user_id = $2`;
// Only tasks of an active plan hold their time: a paused plan frees its slots for other courses.
const HOLDS_SLOT = `EXISTS (SELECT 1 FROM learning.learning_study_plans hp
  WHERE hp.id = t.plan_id AND hp.user_id = t.user_id AND hp.status = 'active')`;
// A card belongs to a course when its word is taught in a published, non-assessment lesson of that course.
const IN_COURSE = `EXISTS (SELECT 1 FROM learning.learning_lesson_lexemes ll
  JOIN learning.learning_lessons cl ON cl.id = ll.lesson_id
  WHERE ll.lexeme_id = c.lexeme_id AND cl.course_id = $3
AND cl.purpose <> 'assessment_bank' AND cl.status = 'published')`;

// Tells a zero-row plan UPDATE apart: the plan is gone (missing), in a status the write does not
// accept (status) or changed by another request (stale).
async function planConflict(db, { planId, userId, courseId, statuses }) {
  const {
    rows: [plan],
  } = await db.query(
    `SELECT p.status FROM learning.learning_study_plans p
WHERE p.id = $1 AND p.user_id = $2 AND p.course_id = $3`,
    [planId, userId, courseId],
  );
  if (!plan) return { conflict: 'missing' };
  return statuses.includes(plan.status) ? { conflict: 'stale' } : { conflict: 'status', status: plan.status };
}

// Unsent reminders of an old schedule (or of a task no longer scheduled) are cancelled with their
// unsent deliveries; sent ones cannot be recalled. Failed events/deliveries are final and kept as they are.
// Event đã dispatch ('processing') giữ nguyên ở đây: delivery 'pending' của nó bị hủy và worker
// (notifications.claimDeliveries) còn kiểm tra lại lịch trước khi gửi, rồi finalizeEvents đóng event.
// Một delivery đã claim và đang gọi FCM vẫn có thể tới máy (payload có scheduledAt/eventKey để app đối chiếu).
async function cancelStaleReminders(db, { userId, taskIds }) {
  await db.query(
    `WITH stale AS (
  SELECT e.id FROM learning.learning_notification_events e
  JOIN learning.learning_plan_tasks t ON t.id = e.task_id AND t.user_id = e.user_id
  WHERE e.user_id = $1 AND e.task_id = ANY($2::uuid[])
    AND (e.schedule_version < t.schedule_version OR t.status <> 'scheduled')
), events AS (
  UPDATE learning.learning_notification_events e SET status = 'cancelled', error_code = 'STALE_SCHEDULE'
  FROM stale WHERE e.id = stale.id AND e.status = 'pending'
)
UPDATE learning.learning_notification_deliveries d SET status = 'cancelled'
FROM stale WHERE d.event_id = stale.id AND d.user_id = $1 AND d.status = 'pending'`,
    [userId, taskIds],
  );
}

// One study reminder per task and schedule_version (event_key is unique). Only future reminders of
// scheduled tasks in an active plan, when the learner keeps notifications and study reminders on.
// Existing events are never revived: a conflicting row is left as it is.
// Giờ yên lặng, giới hạn ≤3 nhắc/ngày và tùy chọn hiện tại được worker áp dụng lúc gửi
// (notifications.dispatchEvents): nhắc vi phạm bị 'skipped', không dời.
// leadMinutes is the default; the learner's notification_preferences.reminderLeadMinutes wins (§10).
async function queueReminders(db, { userId, taskIds, leadMinutes }) {
  await db.query(
    `INSERT INTO learning.learning_notification_events
  (user_id, task_id, type, schedule_version, event_key, scheduled_at, expires_at, next_attempt_at)
SELECT t.user_id, t.id, 'study_reminder', t.schedule_version,
  t.user_id::text || '/' || t.id::text || '/study_reminder/' || t.schedule_version::text,
  t.scheduled_at - lead.span, t.due_at, t.scheduled_at - lead.span
FROM learning.learning_plan_tasks t
JOIN learning.learning_study_plans p ON p.id = t.plan_id AND p.user_id = t.user_id AND p.status = 'active'
JOIN learning.learning_users u ON u.id = t.user_id
CROSS JOIN LATERAL (SELECT make_interval(mins => CASE
  WHEN jsonb_typeof(u.notification_preferences->'reminderLeadMinutes') = 'number'
  THEN (u.notification_preferences->>'reminderLeadMinutes')::int ELSE $3 END) AS span) lead
WHERE t.user_id = $1 AND t.id = ANY($2::uuid[]) AND t.status = 'scheduled'
  AND t.scheduled_at - lead.span > now()
  AND u.notification_preferences->'enabled' IS DISTINCT FROM 'false'::jsonb
  AND coalesce(u.notification_preferences->'enabledTypes', '["study_reminder"]'::jsonb) ? 'study_reminder'
ON CONFLICT DO NOTHING`,
    [userId, taskIds, leadMinutes],
  );
}

export function createRepository(db = getPool()) {
  return {
    // Serializes every schedule change of one learner: overlap checks span all of their courses.
    async lockOwner(params = {}) {
      const { userId } = params;
      await db.query('SELECT 1 FROM learning.learning_users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    },

    // Reconcile on planner access, inside the transaction holding the owner's lock. No background worker
    // is required. A missed lesson may be completed late, but only its latest occurrence gets credit.
    // Reviews require an event in the task window and no remaining course cards due in that window.
    async syncTaskStatuses({ userId } = {}) {
      const { rows } = await db.query(
        `WITH completion AS (
          SELECT t.id, CASE WHEN t.kind = 'lesson' THEN (
            SELECT min(lp.completed_at) FROM learning.learning_lesson_progress lp
            JOIN learning.learning_lessons done ON done.id = lp.lesson_id
            JOIN learning.learning_lessons planned ON planned.id = t.lesson_id
            WHERE lp.user_id = t.user_id AND lp.course_id = t.course_id
              AND done.stable_key = planned.stable_key AND lp.completed_at <= now()
              AND NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks newer
                JOIN learning.learning_lessons nl ON nl.id = newer.lesson_id
                WHERE newer.user_id = t.user_id AND newer.plan_id = t.plan_id
                  AND newer.status IN ('scheduled', 'missed', 'completed')
                  AND nl.stable_key = planned.stable_key
                  AND (newer.scheduled_at, newer.id) > (t.scheduled_at, t.id))
          ) WHEN t.kind = 'review' THEN (
            SELECT max(e.reviewed_at) FROM learning.learning_review_events e
            JOIN learning.learning_review_cards c ON c.id = e.card_id AND c.user_id = e.user_id
            WHERE e.user_id = t.user_id AND (e.course_id IS NULL OR e.course_id = t.course_id)
              AND e.reviewed_at >= t.scheduled_at AND e.reviewed_at <= least(t.due_at, now())
              AND EXISTS (SELECT 1 FROM learning.learning_lesson_lexemes ll
                JOIN learning.learning_lessons l ON l.id = ll.lesson_id
                WHERE ll.lexeme_id = c.lexeme_id AND l.course_id = t.course_id
                  AND l.status = 'published' AND l.purpose <> 'assessment_bank')
              AND NOT EXISTS (SELECT 1 FROM learning.learning_review_cards due
                JOIN learning.learning_lesson_lexemes ll ON ll.lexeme_id = due.lexeme_id
                JOIN learning.learning_lessons l ON l.id = ll.lesson_id
                WHERE due.user_id = t.user_id AND due.created_at <= least(t.due_at, now())
                  AND coalesce((SELECT (history.result->>'dueAt')::timestamptz
                    FROM learning.learning_review_events history
                    WHERE history.card_id = due.id AND history.user_id = t.user_id
                      AND history.reviewed_at <= least(t.due_at, now())
                    ORDER BY history.reviewed_at DESC, history.card_version DESC LIMIT 1),
                    CASE WHEN EXISTS (SELECT 1 FROM learning.learning_review_events later
                      WHERE later.card_id = due.id AND later.user_id = t.user_id
                        AND later.reviewed_at > least(t.due_at, now()))
                      THEN due.created_at ELSE due.due_at END) <= t.due_at
                  AND l.course_id = t.course_id AND l.status = 'published' AND l.purpose <> 'assessment_bank')
          ) WHEN t.kind = 'assessment' THEN (
            -- Sitting the test: an attempt of the linked assignment started after the task was planned
            -- and submitted. Its grading completes the assignment separately (assessments recordResult).
            SELECT min(a.submitted_at) FROM learning.learning_assessment_assignments asg
            JOIN learning.learning_assessment_attempts a ON a.assignment_id = asg.id
            WHERE asg.plan_task_id = t.id AND a.user_id = t.user_id AND a.started_at >= t.created_at
              AND a.submitted_at IS NOT NULL AND a.submitted_at <= now()
          ) WHEN t.kind = 'pronunciation' THEN (
            SELECT min(pa.completed_at) FROM learning.learning_pronunciation_attempts pa
            WHERE pa.task_id = t.pronunciation_task_id AND pa.user_id = t.user_id AND pa.status = 'completed'
              AND pa.created_at >= t.created_at AND pa.completed_at <= now()
          ) END AS completed_at
          FROM learning.learning_plan_tasks t
          WHERE t.user_id = $1 AND t.status IN ('scheduled', 'missed')
        )
        UPDATE learning.learning_plan_tasks t
        SET status = CASE WHEN c.completed_at IS NOT NULL THEN 'completed' ELSE 'missed' END,
          completed_at = c.completed_at, version = t.version + 1, schedule_version = t.schedule_version + 1
        FROM completion c WHERE t.id = c.id AND
          (c.completed_at IS NOT NULL OR (t.status = 'scheduled' AND t.due_at <= now()))
        RETURNING t.id`,
        [userId],
      );
      if (rows.length) await cancelStaleReminders(db, { userId, taskIds: rows.map(({ id }) => id) });
      return rows.length;
    },

    // Undefined when the course is unknown or still a draft. With lock (inside a transaction) the
    // enrollment and the selected plan stay locked until commit, so two requests cannot both create.
    async getPlan(params = {}) {
      const { userId, courseId, lock = false } = params;
      const {
        rows: [access],
      } = await db.query(
        `SELECT c.id AS "courseId", c.language_code AS "languageCode",
          EXISTS (SELECT 1 FROM learning.learning_enrollments e WHERE e.user_id = $1 AND e.course_id = c.id) AS enrolled,
          (lang.enabled AND lang.capabilities->'features'->>'planner' = 'true'
            AND COALESCE(c.feature_flags->>'planner', 'true') = 'true') AS "plannerEnabled",
          (lang.enabled AND lang.capabilities->'features'->>'srs' = 'true'
            AND COALESCE(c.feature_flags->>'srs', 'true') = 'true') AS "srsEnabled",
          (lang.enabled AND lang.capabilities->'features'->>'assessment' = 'true'
            AND COALESCE(c.feature_flags->>'assessment', 'true') = 'true') AS "assessmentEnabled",
          (lang.enabled AND lang.capabilities->'features'->>'pronunciation' = 'true'
            AND COALESCE(c.feature_flags->>'pronunciation', 'true') = 'true') AS "pronunciationEnabled",
          (SELECT u.timezone FROM learning.learning_users u WHERE u.id = $1) AS "userTimezone", now() AS now
        FROM learning.learning_courses c
        JOIN learning.learning_languages lang ON lang.code = c.language_code
        WHERE c.id = $2 AND c.status <> 'draft'`,
        [userId, courseId],
      );
      if (!access) return undefined;
      if (!access.enrolled) return { ...access, plan: undefined };
      if (lock) {
        await db.query(
          `SELECT 1 FROM learning.learning_enrollments
          WHERE user_id = $1 AND course_id = $2 FOR NO KEY UPDATE`,
          [userId, courseId],
        );
      }
      const {
        rows: [plan],
      } = await db.query(
        `SELECT ${PLAN_COLUMNS}
        FROM learning.learning_study_plans p WHERE p.user_id = $1 AND p.course_id = $2
        ORDER BY ${PLAN_ORDER} LIMIT 1 ${lock ? 'FOR NO KEY UPDATE' : ''}`,
        [userId, courseId],
      );
      return { ...access, plan };
    },

    // Without planId a draft plan is created; otherwise the goal is merged into the existing JSONB
    // of an open plan whose version still matches.
    async saveGoals(params = {}) {
      const {
        userId,
        courseId,
        planId,
        expectedVersion,
        weeklyMinutes,
        targetDate = null,
        timezone,
        assessmentCycle = null,
      } = params;
      if (!planId) {
        const {
          rows: [plan],
        } = await db.query(
          `INSERT INTO learning.learning_study_plans AS p
            (user_id, course_id, goal, target_date, timezone, assessment_cycle, status)
          VALUES ($1, $2, jsonb_build_object('weeklyMinutes', $3::int), $4::date, $5, coalesce($6, 'none'), 'draft')
          RETURNING ${PLAN_COLUMNS}`,
          [userId, courseId, weeklyMinutes, targetDate, timezone, assessmentCycle],
        );
        return { plan };
      }
      const {
        rows: [plan],
      } = await db.query(
        `UPDATE learning.learning_study_plans AS p
        SET goal = p.goal || jsonb_build_object('weeklyMinutes', $5::int),
          target_date = coalesce($6::date, p.target_date),
          assessment_cycle = coalesce($8, p.assessment_cycle), version = p.version + 1
        WHERE p.id = $1 AND p.user_id = $2 AND p.course_id = $3 AND p.version = $4 AND p.status = ANY($7::text[])
        RETURNING ${PLAN_COLUMNS}`,
        [planId, userId, courseId, expectedVersion, weeklyMinutes, targetDate, OPEN_STATUSES, assessmentCycle],
      );
      return plan ? { plan } : planConflict(db, { planId, userId, courseId, statuses: OPEN_STATUSES });
    },

    // Availability lives in study_plans.availability; table learning_plan_availability was dropped by 006.
    async updateAvailability(params = {}) {
      const { userId, courseId, planId, expectedVersion, timezone, availability } = params;
      const {
        rows: [plan],
      } = await db.query(
        `UPDATE learning.learning_study_plans AS p
        SET timezone = $5, availability = $6::jsonb, version = p.version + 1
        WHERE p.id = $1 AND p.user_id = $2 AND p.course_id = $3 AND p.version = $4 AND p.status = ANY($7::text[])
        RETURNING ${PLAN_COLUMNS}`,
        [planId, userId, courseId, expectedVersion, timezone, JSON.stringify(availability), OPEN_STATUSES],
      );
      return plan ? { plan } : planConflict(db, { planId, userId, courseId, statuses: OPEN_STATUSES });
    },

    // The occurrence key is scoped to learner and course, so regenerating or replacing a plan
    // cannot give another assignment for the same calendar period.
    async assignPeriodicAssessment({ userId, courseId, key, periodStart, opensAt, dueAt }) {
      await db.query(
        `INSERT INTO learning.learning_assessment_assignments
          (assessment_id, user_id, course_id, occurrence_key, opens_at, due_at)
        SELECT candidate.id, $1, $2, $3, $5, $6
        FROM (
          SELECT DISTINCT ON (a.stable_key) a.id, a.stable_key, a.revision
          FROM learning.learning_assessments a
          JOIN learning.learning_content_imports ci ON ci.id = a.import_id AND ci.status = 'approved'
          WHERE a.course_id = $2 AND a.status = 'published' AND a.kind = 'periodic'
            AND a.duration_minutes * interval '1 minute' <= $6::timestamptz - greatest($5::timestamptz, now())
            AND EXISTS (SELECT 1 FROM learning.learning_assessment_items i WHERE i.assessment_id = a.id)
          ORDER BY a.stable_key, a.revision DESC
        ) candidate
        LEFT JOIN LATERAL (
          SELECT max(previous.opens_at) AS last_assigned
          FROM learning.learning_assessment_assignments previous
          JOIN learning.learning_assessments a ON a.id = previous.assessment_id
          WHERE previous.user_id = $1 AND previous.course_id = $2
            AND a.stable_key = candidate.stable_key AND previous.status <> 'cancelled'
        ) usage ON true
        WHERE NOT EXISTS (
          SELECT 1 FROM learning.learning_assessment_assignments existing
          JOIN learning.learning_assessments a ON a.id = existing.assessment_id AND a.kind = 'periodic'
          WHERE existing.user_id = $1 AND existing.course_id = $2 AND existing.status <> 'cancelled'
            AND (existing.opens_at >= $4 AND existing.opens_at < $6 OR
                 existing.occurrence_key LIKE 'periodic:%' AND existing.opens_at < $6 AND existing.due_at > $4)
        )
        ORDER BY usage.last_assigned NULLS FIRST, candidate.stable_key, candidate.id
        LIMIT 1
        ON CONFLICT (user_id, course_id, occurrence_key) DO NOTHING`,
        [userId, courseId, key, periodStart, opensAt, dueAt],
      );
    },

    async listRecurringPlans({ afterId, limit }) {
      const { rows } = await db.query(
        `SELECT p.id, p.user_id AS "userId", p.course_id AS "courseId", p.timezone,
          p.assessment_cycle AS cycle, p.version, to_char(p.target_date, 'YYYY-MM-DD') AS "targetDate", now() AS now
        FROM learning.learning_study_plans p
        JOIN learning.learning_users u ON u.id = p.user_id AND u.status = 'active'
        JOIN learning.learning_courses c ON c.id = p.course_id AND c.status <> 'draft'
        JOIN learning.learning_languages l ON l.code = c.language_code AND l.enabled
        WHERE p.status = 'active' AND p.assessment_cycle IN ('weekly', 'monthly')
          AND l.capabilities->'features'->>'assessment' = 'true'
          AND coalesce(c.feature_flags->>'assessment', 'true') = 'true'
          AND p.target_date >= (now() AT TIME ZONE p.timezone)::date
          AND ($1::uuid IS NULL OR p.id > $1)
        ORDER BY p.id LIMIT $2`,
        [afterId, limit],
      );
      return rows;
    },

    // Inputs for the scheduler. lo/hi bound the requested days, weekLo/weekHi the ISO weeks around
    // them (weekly budget); dayEnds are the end instants of each requested day (SRS load).
    async getGenerationContext(params = {}) {
      const {
        userId,
        courseId,
        planId,
        languageCode,
        srsEnabled,
        assessmentEnabled = false,
        pronunciationEnabled = false,
        maxAttempts = 1,
        onlyPeriodic = false,
        lo,
        hi,
        weekLo,
        weekHi,
        dayEnds,
        limit,
      } = params;
      const { rows: busy } = await db.query(
        `SELECT t.scheduled_at AS "startsAt", t.due_at AS "endsAt"
        FROM learning.learning_plan_tasks t
        WHERE t.user_id = $1 AND t.status = 'scheduled' AND t.scheduled_at < $3 AND t.due_at > $2 AND ${HOLDS_SLOT}
        ORDER BY t.scheduled_at, t.id`,
        [userId, lo, hi],
      );
      const { rows: planTasks } = await db.query(
        `SELECT t.kind, t.status, t.scheduled_at AS "startsAt",
          t.estimated_minutes AS minutes
        FROM learning.learning_plan_tasks t
        WHERE t.plan_id = $1 AND t.user_id = $2 AND t.scheduled_at >= $3 AND t.scheduled_at < $4
        ORDER BY t.scheduled_at, t.id`,
        [planId, userId, weekLo, weekHi],
      );
      // Published lessons in curriculum order, skipping ones completed (any revision) or already planned.
      // pronunciationTaskId: the lesson's first pronunciation task not planned yet and never completed (§12).
      const lessons = onlyPeriodic
        ? []
        : (
            await db.query(
              `SELECT l.id, l.estimated_minutes AS minutes,
          CASE WHEN $5::boolean THEN (SELECT pt.id FROM learning.learning_pronunciation_tasks pt
            JOIN learning.learning_exercises pe ON pe.id = pt.exercise_id
            JOIN learning.learning_content_imports pi ON pi.id = pt.import_id AND pi.status = 'approved'
            WHERE pe.lesson_id = l.id
              AND NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks pt2
                WHERE pt2.plan_id = $3 AND pt2.pronunciation_task_id = pt.id AND pt2.status IN ('scheduled', 'completed'))
              AND NOT EXISTS (SELECT 1 FROM learning.learning_pronunciation_attempts pa
                WHERE pa.task_id = pt.id AND pa.user_id = $1 AND pa.status = 'completed')
            ORDER BY pe.position, pt.id LIMIT 1) END AS "pronunciationTaskId"
        FROM learning.learning_lessons l
        JOIN learning.learning_units u ON u.id = l.unit_id
        JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.status = 'approved'
        WHERE l.course_id = $2 AND l.status = 'published' AND l.purpose = 'lesson'
          AND NOT EXISTS (SELECT 1 FROM learning.learning_lesson_progress lp
            JOIN learning.learning_lessons done ON done.id = lp.lesson_id
            WHERE lp.user_id = $1 AND lp.course_id = $2 AND lp.completed_at IS NOT NULL AND done.stable_key = l.stable_key)
          AND NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks t
            JOIN learning.learning_lessons planned ON planned.id = t.lesson_id
            WHERE t.plan_id = $3 AND t.user_id = $1 AND t.status IN ('scheduled', 'completed')
              AND planned.stable_key = l.stable_key)
        ORDER BY u.position, l.position, l.id LIMIT $4`,
              [userId, courseId, planId, limit, pronunciationEnabled],
            )
          ).rows;
      // Open assignments to sit before their due time (§12): not already holding a scheduled task, nothing in
      // progress or waiting for grading, and either never attempted or failed with an attempt left.
      let assessments = [];
      if (assessmentEnabled) {
        ({ rows: assessments } = await db.query(
          `SELECT asg.id AS "assignmentId", asg.assessment_id AS "assessmentId", a.duration_minutes AS minutes,
            asg.opens_at AS "opensAt", asg.due_at AS "dueAt"
          FROM learning.learning_assessment_assignments asg
          JOIN learning.learning_assessments a ON a.id = asg.assessment_id AND a.status = 'published'
            AND EXISTS (SELECT 1 FROM learning.learning_content_imports ci WHERE ci.id = a.import_id AND ci.status = 'approved')
          LEFT JOIN LATERAL (SELECT x.status, x.passed FROM learning.learning_assessment_attempts x
            WHERE x.assignment_id = asg.id ORDER BY x.attempt_no DESC LIMIT 1) latest ON true
          WHERE asg.user_id = $1 AND asg.course_id = $2 AND asg.status = 'assigned'
            AND asg.due_at > $3 AND asg.opens_at < $4
            AND (NOT $7::boolean OR a.kind = 'periodic')
            AND NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks lt WHERE lt.id = asg.plan_task_id AND lt.status = 'scheduled')
            AND (latest.status IS NULL OR (latest.status = 'graded' AND latest.passed = false
              AND (SELECT count(*) FROM learning.learning_assessment_attempts n
                WHERE n.assignment_id = asg.id AND n.status <> 'cancelled') < $5))
          ORDER BY asg.due_at, asg.id LIMIT $6`,
          [userId, courseId, lo, hi, maxAttempts, limit, onlyPeriodic],
        ));
      }
      let dueByDay = dayEnds.map(() => 0);
      if (srsEnabled && !onlyPeriodic) {
        // Cumulative: cards of this course due before the end of each day.
        const { rows } = await db.query(
          `SELECT b.i::int AS day, count(c.id)::int AS due
          FROM unnest($4::timestamptz[]) WITH ORDINALITY AS b(bound, i)
          LEFT JOIN learning.learning_review_cards c ON c.user_id = $1 AND c.language_code = $2
            AND c.due_at < b.bound AND ${IN_COURSE}
          GROUP BY b.i ORDER BY b.i`,
          [userId, languageCode, courseId, dayEnds],
        );
        dueByDay = rows.map(({ due }) => due);
      }
      return { busy, planTasks, lessons, assessments, dueByDay };
    },

    // Undefined when no other scheduled task of an active plan of the learner overlaps [startsAt, endsAt).
    async findOverlap(params = {}) {
      const { userId, startsAt, endsAt, excludeTaskId = null } = params;
      const {
        rows: [task],
      } = await db.query(
        `SELECT t.id FROM learning.learning_plan_tasks t
        WHERE t.user_id = $1 AND t.status = 'scheduled' AND t.scheduled_at < $3 AND t.due_at > $2
          AND ($4::uuid IS NULL OR t.id <> $4) AND ${HOLDS_SLOT}
        ORDER BY t.scheduled_at, t.id LIMIT 1`,
        [userId, startsAt, endsAt, excludeTaskId],
      );
      return task;
    },

    // Minutes of the plan's scheduled and completed tasks starting in [lo, hi), one task excluded.
    async plannedMinutes(params = {}) {
      const { userId, planId, lo, hi, excludeTaskId = null } = params;
      const {
        rows: [{ minutes }],
      } = await db.query(
        `SELECT coalesce(sum(t.estimated_minutes), 0)::int AS minutes
        FROM learning.learning_plan_tasks t
        WHERE t.plan_id = $1 AND t.user_id = $2 AND t.status IN ('scheduled', 'completed')
          AND t.scheduled_at >= $3 AND t.scheduled_at < $4 AND ($5::uuid IS NULL OR t.id <> $5)`,
        [planId, userId, lo, hi, excludeTaskId],
      );
      return minutes;
    },

    // Call inside the transaction that locked the owner and the plan. Each row is inserted only if
    // it overlaps no scheduled task of an active plan and its lesson is not planned yet; a skipped row
    // is reported as a conflict so the service rolls everything back.
    async generateTasks(params = {}) {
      const { userId, courseId, planId, expectedVersion, tasks, reminderLeadMinutes } = params;
      const { rows: inserted } = await db.query(
        `INSERT INTO learning.learning_plan_tasks
          (plan_id, user_id, course_id, kind, lesson_id, assessment_id, pronunciation_task_id, scheduled_at, due_at,
            estimated_minutes)
        SELECT $3, $1, $2, n.kind, n.lesson_id, n.assessment_id, n.pronunciation_task_id, n.scheduled_at, n.due_at,
          n.estimated_minutes
        FROM jsonb_to_recordset($4::jsonb) AS n(kind text, lesson_id uuid, assessment_id uuid, pronunciation_task_id uuid,
          assignment_id uuid, scheduled_at timestamptz, due_at timestamptz, estimated_minutes integer)
        WHERE NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks t
            WHERE t.user_id = $1 AND t.status = 'scheduled' AND t.scheduled_at < n.due_at AND t.due_at > n.scheduled_at
              AND ${HOLDS_SLOT})
          AND (n.lesson_id IS NULL OR NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks t
            WHERE t.plan_id = $3 AND t.lesson_id = n.lesson_id AND t.status IN ('scheduled', 'completed')))
          AND (n.pronunciation_task_id IS NULL OR NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks t
            WHERE t.plan_id = $3 AND t.pronunciation_task_id = n.pronunciation_task_id
              AND t.status IN ('scheduled', 'completed')))
          AND (n.assignment_id IS NULL OR NOT EXISTS (SELECT 1 FROM learning.learning_assessment_assignments asg
            JOIN learning.learning_plan_tasks t ON t.id = asg.plan_task_id
            WHERE asg.id = n.assignment_id AND t.status = 'scheduled'))
        RETURNING id`,
        [userId, courseId, planId, JSON.stringify(tasks)],
      );
      if (inserted.length !== tasks.length) return { conflict: 'overlap' };
      // An assignment points at the task that plans it; a retake task replaces the finished one.
      const links = tasks.filter((task) => task.assignment_id);
      if (links.length) {
        await db.query(
          `UPDATE learning.learning_assessment_assignments asg SET plan_task_id = t.id
          FROM jsonb_to_recordset($3::jsonb) AS n(assignment_id uuid, assessment_id uuid, scheduled_at timestamptz)
          JOIN learning.learning_plan_tasks t ON t.plan_id = $2 AND t.user_id = $1 AND t.kind = 'assessment'
            AND t.assessment_id = n.assessment_id AND t.scheduled_at = n.scheduled_at AND t.status = 'scheduled'
          WHERE asg.id = n.assignment_id AND asg.user_id = $1`,
          [userId, planId, JSON.stringify(links)],
        );
      }
      // Confirming a schedule activates a draft plan. Throws 23505 if another plan of the course is active.
      const {
        rows: [plan],
      } = await db.query(
        `UPDATE learning.learning_study_plans AS p
        SET version = p.version + 1, status = 'active', confirmed_at = coalesce(p.confirmed_at, now())
        WHERE p.id = $1 AND p.user_id = $2 AND p.course_id = $3 AND p.version = $4
          AND p.status IN ('draft', 'active')
        RETURNING ${PLAN_COLUMNS}`,
        [planId, userId, courseId, expectedVersion],
      );
      if (!plan) return planConflict(db, { planId, userId, courseId, statuses: ['draft', 'active'] });
      await queueReminders(db, { userId, taskIds: inserted.map(({ id }) => id), leadMinutes: reminderLeadMinutes });
      return { plan };
    },

    async describeSuggestedTasks(tasks) {
      const { rows } = await db.query(
        `SELECT t.kind, ${TASK_TITLE} AS title, t.estimated_minutes AS "estimatedMinutes",
          t.scheduled_at AS "startsAt"
        FROM jsonb_to_recordset($1::jsonb) AS t(kind text, lesson_id uuid, assessment_id uuid,
          estimated_minutes integer, scheduled_at timestamptz)
        ${TASK_TITLES}
        ORDER BY t.scheduled_at`,
        [JSON.stringify(tasks)],
      );
      return rows;
    },

    // lo/hi are instants computed by the service; a task belongs to the range where it starts.
    async listTasks(params = {}) {
      const { userId, courseId, planId = null, lo, hi, limit } = params;
      const { rows } = await db.query(
        `SELECT ${TASK_COLUMNS}
        FROM learning.learning_plan_tasks t ${TASK_TITLES}
        WHERE t.user_id = $1 AND t.course_id = $2 AND ($3::uuid IS NULL OR t.plan_id = $3)
          AND t.scheduled_at >= $4 AND t.scheduled_at < $5
        ORDER BY t.scheduled_at, t.id LIMIT $6`,
        [userId, courseId, planId, lo, hi, limit],
      );
      return rows;
    },

    // Only the owner's task is visible. With lock the task and its plan stay locked until commit.
    async findTask(params = {}) {
      const { userId, taskId, lock = false } = params;
      const {
        rows: [task],
      } = await db.query(`${TASK_STATE} ${lock ? 'FOR NO KEY UPDATE OF t, p' : ''}`, [taskId, userId]);
      return task;
    },

    // Moves a scheduled task of an active plan whose scheduleVersion still matches. Otherwise returns
    // { current } (undefined when the task is not the owner's) so the service can name the reason.
    async rescheduleTask(params = {}) {
      const { userId, taskId, expectedVersion, startsAt, endsAt, reminderLeadMinutes } = params;
      const {
        rows: [task],
      } = await db.query(
        `WITH moved AS (
          UPDATE learning.learning_plan_tasks AS t SET scheduled_at = $4, due_at = $5,
            version = t.version + 1, schedule_version = t.schedule_version + 1
          WHERE t.id = $1 AND t.user_id = $2 AND t.schedule_version = $3 AND t.status = 'scheduled'
            AND EXISTS (SELECT 1 FROM learning.learning_study_plans p
              WHERE p.id = t.plan_id AND p.user_id = t.user_id AND p.status = 'active')
          RETURNING t.id, t.plan_id, t.kind, t.lesson_id, t.assessment_id, t.pronunciation_task_id, t.scheduled_at, t.due_at, t.status,
            t.schedule_version, t.estimated_minutes
        )
        SELECT ${TASK_COLUMNS} FROM moved t ${TASK_TITLES}`,
        [taskId, userId, expectedVersion, startsAt, endsAt],
      );
      if (!task) {
        const {
          rows: [current],
        } = await db.query(TASK_STATE, [taskId, userId]);
        return { current };
      }
      await cancelStaleReminders(db, { userId, taskIds: [taskId] });
      await queueReminders(db, { userId, taskIds: [taskId], leadMinutes: reminderLeadMinutes });
      return { task };
    },

    // Only an active plan at expectedVersion is paused. Scheduled tasks keep their times, history and
    // completed_at, but get a new schedule_version so reminders of the old schedule become stale.
    // Every unsent reminder of the plan is cancelled, also those left on completed or missed tasks.
    async pausePlan(params = {}) {
      const { userId, courseId, planId, expectedVersion } = params;
      const {
        rows: [plan],
      } = await db.query(
        `UPDATE learning.learning_study_plans AS p
        SET status = 'paused', version = p.version + 1
        WHERE p.id = $1 AND p.user_id = $2 AND p.course_id = $3 AND p.status = 'active' AND p.version = $4
        RETURNING ${PLAN_COLUMNS}`,
        [planId, userId, courseId, expectedVersion],
      );
      if (!plan) return planConflict(db, { planId, userId, courseId, statuses: ['active'] });
      await db.query(
        `UPDATE learning.learning_plan_tasks AS t
        SET schedule_version = t.schedule_version + 1, version = t.version + 1
        WHERE t.plan_id = $1 AND t.user_id = $2 AND t.status = 'scheduled'`,
        [planId, userId],
      );
      const { rows: tasks } = await db.query(
        `SELECT DISTINCT e.task_id AS id
        FROM learning.learning_notification_events e
        JOIN learning.learning_plan_tasks t ON t.id = e.task_id AND t.user_id = e.user_id
        WHERE t.plan_id = $1 AND e.user_id = $2 AND e.status IN ('pending', 'processing')`,
        [planId, userId],
      );
      await cancelStaleReminders(db, { userId, taskIds: tasks.map(({ id }) => id) });
      return { plan };
    },

    // Only a paused plan at expectedVersion is resumed; throws 23505 if another plan of the course is
    // active. Tasks not over yet get a new schedule_version and fresh future reminders; cancelled
    // events are never revived and no reminder is sent late.
    // Expired tasks, including those that elapsed while paused, are reconciled before resuming.
    async resumePlan(params = {}) {
      const { userId, courseId, planId, expectedVersion, reminderLeadMinutes } = params;
      const {
        rows: [plan],
      } = await db.query(
        `UPDATE learning.learning_study_plans AS p
        SET status = 'active', confirmed_at = coalesce(p.confirmed_at, now()), version = p.version + 1
        WHERE p.id = $1 AND p.user_id = $2 AND p.course_id = $3 AND p.status = 'paused' AND p.version = $4
        RETURNING ${PLAN_COLUMNS}`,
        [planId, userId, courseId, expectedVersion],
      );
      if (!plan) return planConflict(db, { planId, userId, courseId, statuses: ['paused'] });
      // A paused plan held no slots: future tasks now overlapping another active plan's task are cancelled,
      // so their lessons can be planned again.
      const { rows: displaced } = await db.query(
        `UPDATE learning.learning_plan_tasks AS t
        SET status = 'cancelled', version = t.version + 1, schedule_version = t.schedule_version + 1
        WHERE t.plan_id = $1 AND t.user_id = $2 AND t.status = 'scheduled' AND t.due_at > now()
          AND EXISTS (SELECT 1 FROM learning.learning_plan_tasks o
            JOIN learning.learning_study_plans op ON op.id = o.plan_id AND op.user_id = o.user_id AND op.status = 'active'
            WHERE o.user_id = t.user_id AND o.plan_id <> t.plan_id AND o.status = 'scheduled'
              AND o.scheduled_at < t.due_at AND o.due_at > t.scheduled_at)
        RETURNING t.id`,
        [planId, userId],
      );
      if (displaced.length) await cancelStaleReminders(db, { userId, taskIds: displaced.map(({ id }) => id) });
      const { rows: future } = await db.query(
        `UPDATE learning.learning_plan_tasks AS t
        SET schedule_version = t.schedule_version + 1, version = t.version + 1
        WHERE t.plan_id = $1 AND t.user_id = $2 AND t.status = 'scheduled' AND t.due_at > now()
        RETURNING t.id`,
        [planId, userId],
      );
      const taskIds = future.map(({ id }) => id);
      await cancelStaleReminders(db, { userId, taskIds });
      await queueReminders(db, { userId, taskIds, leadMinutes: reminderLeadMinutes });
      if (!displaced.length) return { plan };
      // Progress was read before the displaced tasks were cancelled.
      const {
        rows: [current],
      } = await db.query(
        `SELECT ${PLAN_COLUMNS} FROM learning.learning_study_plans p WHERE p.id = $1 AND p.user_id = $2`,
        [planId, userId],
      );
      return { plan: current };
    },

    // Owner and plan are locked by the service. Completion never fabricates lesson/review results.
    async closePlan({ userId, courseId, planId, expectedVersion, status }) {
      const {
        rows: [changed],
      } = await db.query(
        `UPDATE learning.learning_study_plans p SET status=$5, version=p.version+1
          WHERE p.id=$1 AND p.user_id=$2 AND p.course_id=$3 AND p.version=$4
            AND p.status IN ('draft','active','paused')
            AND ($5='cancelled' OR (p.status IN ('active','paused')
              AND EXISTS (SELECT 1 FROM learning.learning_plan_tasks t WHERE t.plan_id=p.id AND t.user_id=p.user_id)
              AND NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks t
                WHERE t.plan_id=p.id AND t.user_id=p.user_id AND t.status IN ('scheduled','missed'))))
          RETURNING p.id`,
        [planId, userId, courseId, expectedVersion, status],
      );
      if (!changed) return undefined;
      if (status === 'cancelled') {
        await db.query(
          `UPDATE learning.learning_plan_tasks SET status='cancelled',
          version=version+1, schedule_version=schedule_version+1
          WHERE plan_id=$1 AND user_id=$2 AND status='scheduled'`,
          [planId, userId],
        );
      }
      const { rows } = await db.query('SELECT id FROM learning.learning_plan_tasks WHERE plan_id=$1 AND user_id=$2', [
        planId,
        userId,
      ]);
      await cancelStaleReminders(db, { userId, taskIds: rows.map(({ id }) => id) });
      const {
        rows: [plan],
      } = await db.query(`SELECT ${PLAN_COLUMNS} FROM learning.learning_study_plans p WHERE p.id=$1 AND p.user_id=$2`, [
        planId,
        userId,
      ]);
      return plan;
    },

    async deleteDraftPlan({ userId, courseId, planId, expectedVersion }) {
      const { rows } = await db.query(
        `DELETE FROM learning.learning_study_plans p
        WHERE p.id=$1 AND p.user_id=$2 AND p.course_id=$3 AND p.version=$4 AND p.status='draft'
          AND NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks t WHERE t.plan_id=p.id)
        RETURNING p.id`,
        [planId, userId, courseId, expectedVersion],
      );
      return rows.length > 0;
    },

    async setTaskStatus({ userId, taskId, expectedVersion, status }) {
      const {
        rows: [task],
      } = await db.query(
        `WITH changed AS (
        UPDATE learning.learning_plan_tasks t SET status=$4,
          version=t.version+1, schedule_version=t.schedule_version+1
        WHERE t.id=$1 AND t.user_id=$2 AND t.schedule_version=$3 AND t.status IN ('scheduled','missed')
          AND t.kind <> 'assessment' AND EXISTS (SELECT 1 FROM learning.learning_study_plans p
            WHERE p.id=t.plan_id AND p.user_id=t.user_id AND p.status IN ('active','paused'))
        RETURNING t.*)
        SELECT ${TASK_COLUMNS} FROM changed t ${TASK_TITLES}`,
        [taskId, userId, expectedVersion, status],
      );
      if (task) await cancelStaleReminders(db, { userId, taskIds: [taskId] });
      return task;
    },

    async getTask({ userId, taskId }) {
      const {
        rows: [task],
      } = await db.query(
        `SELECT ${TASK_COLUMNS}
        FROM learning.learning_plan_tasks t ${TASK_TITLES} WHERE t.id=$1 AND t.user_id=$2`,
        [taskId, userId],
      );
      return task;
    },
  };
}
