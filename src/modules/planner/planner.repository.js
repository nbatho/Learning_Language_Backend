import { getPool } from '../../database/pool.js';

// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
// Locks use FOR NO KEY UPDATE in the order user → enrollment → plan → task: planner writes of one
// learner run one at a time, while foreign-key checks of other modules on those rows are not blocked.
const PLAN_COLUMNS = `p.id, p.course_id AS "courseId", p.status, p.timezone,
  p.goal->'weeklyMinutes' AS "weeklyMinutes", to_char(p.target_date, 'YYYY-MM-DD') AS "targetDate",
  p.availability, p.version, p.confirmed_at AS "confirmedAt"`;
// Current plan first: active, paused, draft, then history; newest and id break ties.
const PLAN_ORDER = `CASE p.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 WHEN 'draft' THEN 2 ELSE 3 END,
  p.created_at DESC, p.id DESC`;
const OPEN_STATUSES = ['draft', 'active', 'paused'];
// Titles come only from approved, non-draft content; otherwise a neutral label is shown.
const TASK_COLUMNS = `t.id, t.plan_id AS "planId",
  left(CASE t.kind WHEN 'lesson' THEN coalesce(l.title, 'Bài học')
    WHEN 'assessment' THEN coalesce(a.title, 'Bài kiểm tra')
    WHEN 'pronunciation' THEN 'Luyện phát âm' ELSE 'Ôn tập từ vựng' END, 200) AS title,
  t.scheduled_at AS "startsAt", t.due_at AS "endsAt", t.status, t.schedule_version AS "scheduleVersion"`;
// One-to-one joins on primary keys: a task never turns into several rows.
const TASK_TITLES = `LEFT JOIN learning.learning_lessons l ON l.id = t.lesson_id AND l.status <> 'draft'
    AND EXISTS (SELECT 1 FROM learning.learning_content_imports i WHERE i.id = l.import_id AND i.status = 'approved')
  LEFT JOIN learning.learning_assessments a ON a.id = t.assessment_id AND a.status <> 'draft'
    AND EXISTS (SELECT 1 FROM learning.learning_content_imports i WHERE i.id = a.import_id AND i.status = 'approved')`;
// What the service checks before moving a task, with the scheduling inputs of its plan.
const TASK_STATE = `SELECT t.id, t.plan_id AS "planId", t.course_id AS "courseId", t.kind, t.status,
    t.estimated_minutes AS "estimatedMinutes", t.schedule_version AS "scheduleVersion", t.scheduled_at AS "startsAt",
    p.status AS "planStatus", p.timezone, p.availability, p.goal->'weeklyMinutes' AS "weeklyMinutes"
  FROM learning.learning_plan_tasks t
  JOIN learning.learning_study_plans p ON p.id = t.plan_id AND p.user_id = t.user_id
  WHERE t.id = $1 AND t.user_id = $2`;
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
// unsent deliveries; sent ones cannot be recalled.
// TODO: Worker gửi thông báo chưa được triển khai. Event/delivery đang 'processing' (đã claim) giữ
// nguyên trạng thái ở đây; worker phải kiểm tra lại task.status = 'scheduled', plan.status = 'active'
// và event.schedule_version = task.schedule_version ngay trước khi gửi. Thay đổi dữ liệu ở đây
// chưa bảo đảm một nhắc đã claim không bị gửi.
async function cancelStaleReminders(db, { userId, taskIds }) {
  await db.query(
    `WITH stale AS (
      SELECT e.id FROM learning.learning_notification_events e
      JOIN learning.learning_plan_tasks t ON t.id = e.task_id AND t.user_id = e.user_id
      WHERE e.user_id = $1 AND e.task_id = ANY($2::uuid[])
        AND (e.schedule_version < t.schedule_version OR t.status <> 'scheduled')
    ), events AS (
      UPDATE learning.learning_notification_events e SET status = 'cancelled'
      FROM stale WHERE e.id = stale.id AND (e.status = 'pending' OR (e.status = 'failed' AND e.retry_count < 3))
    )
    UPDATE learning.learning_notification_deliveries d SET status = 'cancelled'
    FROM stale WHERE d.event_id = stale.id AND d.user_id = $1
      AND (d.status = 'pending' OR (d.status = 'failed' AND d.retry_count < 3))`,
    [userId, taskIds],
  );
}

// One study reminder per task and schedule_version (event_key is unique). Only future reminders of
// scheduled tasks in an active plan, when the learner keeps notifications and study reminders on.
// Existing events are never revived: a conflicting row is left as it is.
// TODO: Chưa có cơ chế giờ yên lặng (quietStart/quietEnd/timezone trong notification_preferences)
// và giới hạn ≤3 sự kiện/ngày/user (docs/database-design.md) ở thời điểm tạo nhắc. Cần chốt nhắc rơi
// vào giờ yên lặng/vượt giới hạn thì bỏ ('skipped') hay dời; hiện event được tạo 'pending' và
// worker/notifications.queueReminder (chưa triển khai) phải áp dụng các quy tắc này trước khi gửi.
async function queueReminders(db, { userId, taskIds, leadMinutes }) {
  await db.query(
    `INSERT INTO learning.learning_notification_events
      (user_id, task_id, type, schedule_version, event_key, scheduled_at, expires_at, next_attempt_at)
    SELECT t.user_id, t.id, 'study_reminder', t.schedule_version,
      t.user_id::text || '/' || t.id::text || '/study_reminder/' || t.schedule_version::text,
      t.scheduled_at - make_interval(mins => $3), t.due_at, t.scheduled_at - make_interval(mins => $3)
    FROM learning.learning_plan_tasks t
    JOIN learning.learning_study_plans p ON p.id = t.plan_id AND p.user_id = t.user_id AND p.status = 'active'
    JOIN learning.learning_users u ON u.id = t.user_id
    WHERE t.user_id = $1 AND t.id = ANY($2::uuid[]) AND t.status = 'scheduled'
      AND t.scheduled_at - make_interval(mins => $3) > now()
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
      const { userId, courseId, planId, expectedVersion, weeklyMinutes, targetDate = null, timezone } = params;
      if (!planId) {
        const {
          rows: [plan],
        } = await db.query(
          `INSERT INTO learning.learning_study_plans AS p
            (user_id, course_id, goal, target_date, timezone, assessment_cycle, status)
          VALUES ($1, $2, jsonb_build_object('weeklyMinutes', $3::int), $4::date, $5, 'none', 'draft')
          RETURNING ${PLAN_COLUMNS}`,
          [userId, courseId, weeklyMinutes, targetDate, timezone],
        );
        return { plan };
      }
      const {
        rows: [plan],
      } = await db.query(
        `UPDATE learning.learning_study_plans AS p
        SET goal = p.goal || jsonb_build_object('weeklyMinutes', $5::int),
          target_date = coalesce($6::date, p.target_date), version = p.version + 1
        WHERE p.id = $1 AND p.user_id = $2 AND p.course_id = $3 AND p.version = $4 AND p.status = ANY($7::text[])
        RETURNING ${PLAN_COLUMNS}`,
        [planId, userId, courseId, expectedVersion, weeklyMinutes, targetDate, OPEN_STATUSES],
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

    // Inputs for the scheduler. lo/hi bound the requested days, weekLo/weekHi the ISO weeks around
    // them (weekly budget); dayEnds are the end instants of each requested day (SRS load).
    async getGenerationContext(params = {}) {
      const { userId, courseId, planId, languageCode, srsEnabled, lo, hi, weekLo, weekHi, dayEnds, limit } = params;
      const { rows: busy } = await db.query(
        `SELECT t.scheduled_at AS "startsAt", t.due_at AS "endsAt"
        FROM learning.learning_plan_tasks t
        WHERE t.user_id = $1 AND t.status = 'scheduled' AND t.scheduled_at < $3 AND t.due_at > $2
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
      const { rows: lessons } = await db.query(
        `SELECT l.id, l.estimated_minutes AS minutes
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
        [userId, courseId, planId, limit],
      );
      let dueByDay = dayEnds.map(() => 0);
      if (srsEnabled) {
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
      return { busy, planTasks, lessons, dueByDay };
    },

    // Undefined when no other scheduled task of the learner overlaps [startsAt, endsAt).
    async findOverlap(params = {}) {
      const { userId, startsAt, endsAt, excludeTaskId = null } = params;
      const {
        rows: [task],
      } = await db.query(
        `SELECT t.id FROM learning.learning_plan_tasks t
        WHERE t.user_id = $1 AND t.status = 'scheduled' AND t.scheduled_at < $3 AND t.due_at > $2
          AND ($4::uuid IS NULL OR t.id <> $4)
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
    // it overlaps no scheduled task of the learner and its lesson is not planned yet; a skipped row
    // is reported as a conflict so the service rolls everything back.
    async generateTasks(params = {}) {
      const { userId, courseId, planId, expectedVersion, tasks, reminderLeadMinutes } = params;
      const { rows: inserted } = await db.query(
        `INSERT INTO learning.learning_plan_tasks
          (plan_id, user_id, course_id, kind, lesson_id, scheduled_at, due_at, estimated_minutes)
        SELECT $3, $1, $2, n.kind, n.lesson_id, n.scheduled_at, n.due_at, n.estimated_minutes
        FROM jsonb_to_recordset($4::jsonb) AS n(kind text, lesson_id uuid, scheduled_at timestamptz,
          due_at timestamptz, estimated_minutes integer)
        WHERE NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks t
            WHERE t.user_id = $1 AND t.status = 'scheduled' AND t.scheduled_at < n.due_at AND t.due_at > n.scheduled_at)
          AND (n.lesson_id IS NULL OR NOT EXISTS (SELECT 1 FROM learning.learning_plan_tasks t
            WHERE t.plan_id = $3 AND t.lesson_id = n.lesson_id AND t.status IN ('scheduled', 'completed')))
        RETURNING id`,
        [userId, courseId, planId, JSON.stringify(tasks)],
      );
      if (inserted.length !== tasks.length) return { conflict: 'overlap' };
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
          RETURNING t.id, t.plan_id, t.kind, t.lesson_id, t.assessment_id, t.scheduled_at, t.due_at, t.status,
            t.schedule_version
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
        WHERE t.plan_id = $1 AND e.user_id = $2
          AND (e.status = 'pending' OR (e.status = 'failed' AND e.retry_count < 3))`,
        [planId, userId],
      );
      await cancelStaleReminders(db, { userId, taskIds: tasks.map(({ id }) => id) });
      return { plan };
    },

    // Only a paused plan at expectedVersion is resumed; throws 23505 if another plan of the course is
    // active. Tasks not over yet get a new schedule_version and fresh future reminders; cancelled
    // events are never revived and no reminder is sent late.
    // TODO: Chưa có quy tắc cho task đã qua giờ trong lúc tạm dừng (đánh 'missed', 'skipped' hay xếp
    // lại) và chưa có job đánh dấu task quá hạn. Các task này giữ nguyên 'scheduled' và giờ cũ, không
    // có nhắc mới; bài học của chúng vẫn bị coi là đã xếp cho tới khi người học dời hoặc có chính sách.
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
      return { plan };
    },
  };
}
