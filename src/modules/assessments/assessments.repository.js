import { getPool } from '../../database/pool.js';

// Bind queries to the transaction client from the service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
const ASSESSMENT_COLUMNS = `a.id, a.course_id AS "courseId", a.title, a.kind AS type,
  a.duration_minutes AS "durationMinutes",
  (SELECT count(*)::int FROM learning.learning_assessment_sections s WHERE s.assessment_id = a.id) AS "sectionCount",
  a.status`;
// Learners only see published revisions whose content import was approved.
const VISIBLE_ASSESSMENT = `(a.status = 'published' AND EXISTS (SELECT 1 FROM learning.learning_content_imports ci
  WHERE ci.id = a.import_id AND ci.status = 'approved'))`;
// Needs `c` (course) and `lang` (its language). An empty course flag inherits the language capability.
const ASSESSMENT_ENABLED = `(lang.enabled AND lang.capabilities->'features'->>'assessment' = 'true'
  AND COALESCE(c.feature_flags->>'assessment', 'true') = 'true')`;
const ATTEMPT_COLUMNS = `t.id, t.assignment_id AS "assignmentId", t.status, t.expires_at AS "expiresAt",
  t.result_version AS version, t.passed`;
// Needs `asg` (assignment). Cancelled attempts do not count toward the attempt limit; timed-out ones do
// (they are submitted, not cancelled). The latest attempt is the one with the highest attempt_no.
const ATTEMPT_SUMMARY = `
  (SELECT count(*)::int FROM learning.learning_assessment_attempts n
    WHERE n.assignment_id = asg.id AND n.status <> 'cancelled') AS "attemptCount",
  latest.id AS "latestAttemptId", latest.status AS "latestAttemptStatus", latest.passed AS "latestPassed",
  latest.expires_at AS "latestAttemptExpiresAt",
  coalesce(latest.status = 'in_progress' AND latest.expires_at <= now(), false) AS "latestAttemptTimedOut",
  now() >= asg.due_at AS "pastDue"`;
const LATEST_ATTEMPT = `LEFT JOIN LATERAL (SELECT l.id, l.status, l.passed, l.total_score, l.expires_at FROM learning.learning_assessment_attempts l
  WHERE l.assignment_id = asg.id ORDER BY l.attempt_no DESC LIMIT 1) latest ON true`;

export function createRepository(db = getPool()) {
  return {
    // Undefined when the course is unknown or still a draft.
    async getCourseAccess(params = {}) {
      const { userId, courseId } = params;
      const {
        rows: [access],
      } = await db.query(
        `SELECT
          EXISTS (SELECT 1 FROM learning.learning_enrollments e WHERE e.user_id = $1 AND e.course_id = c.id) AS enrolled,
          ${ASSESSMENT_ENABLED} AS "assessmentEnabled"
        FROM learning.learning_courses c
        JOIN learning.learning_languages lang ON lang.code = c.language_code
        WHERE c.id = $2 AND c.status <> 'draft'`,
        [userId, courseId],
      );
      return access;
    },

    // Keyset page on (published_at, id). The cursor keeps only the id; its published_at is re-read.
    // Undefined when the cursor does not point at a published revision of this course.
    async listAssessments(params = {}) {
      const { courseId, afterId = null, limit } = params;
      if (afterId) {
        const {
          rows: [after],
        } = await db.query(
          `SELECT 1 FROM learning.learning_assessments
          WHERE id = $1 AND course_id = $2 AND published_at IS NOT NULL`,
          [afterId, courseId],
        );
        if (!after) return undefined;
      }
      const { rows } = await db.query(
        `SELECT ${ASSESSMENT_COLUMNS}
        FROM learning.learning_assessments a
        WHERE a.course_id = $1 AND ${VISIBLE_ASSESSMENT}
          AND ($2::uuid IS NULL OR (a.published_at, a.id) >
            (SELECT p.published_at, p.id FROM learning.learning_assessments p WHERE p.id = $2::uuid))
        ORDER BY a.published_at, a.id LIMIT $3`,
        [courseId, afterId, limit + 1],
      );
      const items = rows.slice(0, limit);
      return { items, next: rows.length > limit ? items.at(-1).id : null };
    },

    // Undefined for drafts, archived revisions, unapproved imports and draft courses.
    async getAssessment(params = {}) {
      const { assessmentId } = params;
      const {
        rows: [assessment],
      } = await db.query(
        `SELECT ${ASSESSMENT_COLUMNS}
        FROM learning.learning_assessments a
        JOIN learning.learning_courses c ON c.id = a.course_id AND c.status <> 'draft'
        WHERE a.id = $1 AND ${VISIBLE_ASSESSMENT}`,
        [assessmentId],
      );
      return assessment;
    },

    // Own assignments of visible assessments in courses where assessments are enabled.
    async listAssignments(params = {}) {
      const { userId } = params;
      const { rows } = await db.query(
        `SELECT asg.id, asg.assessment_id AS "assessmentId",
          asg.opens_at AS "opensAt", asg.due_at AS "dueAt", asg.status, a.kind, ${ATTEMPT_SUMMARY},
          CASE WHEN a.kind = 'periodic' AND latest.status = 'graded' THEN latest.total_score END AS "latestScore",
          CASE WHEN a.kind = 'periodic' AND latest.status = 'graded'
            THEN md5(jsonb_build_array(a.blueprint_key, a.blueprint_version, a.blueprint)::text)
          END AS "comparisonKey"
        FROM learning.learning_assessment_assignments asg
        JOIN learning.learning_assessments a ON a.id = asg.assessment_id
        ${LATEST_ATTEMPT}
        JOIN learning.learning_courses c ON c.id = asg.course_id AND c.status <> 'draft'
        JOIN learning.learning_languages lang ON lang.code = c.language_code
        WHERE asg.user_id = $1 AND ${VISIBLE_ASSESSMENT} AND ${ASSESSMENT_ENABLED}
          AND EXISTS (SELECT 1 FROM learning.learning_enrollments e
            WHERE e.user_id = asg.user_id AND e.course_id = asg.course_id)
        ORDER BY asg.due_at, asg.id`,
        [userId],
      );
      return rows;
    },

    // Call inside a transaction: the assignment stays locked until commit. Time checks use server time.
    async lockAssignment(params = {}) {
      const { userId, assignmentId } = params;
      const {
        rows: [assignment],
      } = await db.query(
        `SELECT asg.id, asg.course_id AS "courseId", asg.status,
          ${VISIBLE_ASSESSMENT} AS "assessmentAvailable",
          now() < asg.opens_at AS "notYetOpen", now() >= asg.due_at AS "pastDue"
        FROM learning.learning_assessment_assignments asg
        JOIN learning.learning_assessments a ON a.id = asg.assessment_id
        WHERE asg.id = $1 AND asg.user_id = $2
        FOR UPDATE OF asg`,
        [assignmentId, userId],
      );
      return assignment;
    },

    async findAttemptByRequest(params = {}) {
      const { userId, clientRequestId } = params;
      const {
        rows: [attempt],
      } = await db.query(
        `SELECT ${ATTEMPT_COLUMNS}
        FROM learning.learning_assessment_attempts t
        WHERE t.user_id = $1 AND t.client_request_id = $2`,
        [userId, clientRequestId],
      );
      return attempt;
    },

    async listAttempts(params = {}) {
      const { assignmentId } = params;
      const { rows } = await db.query(
        `SELECT ${ATTEMPT_COLUMNS}, t.expires_at <= now() AS "timedOut"
        FROM learning.learning_assessment_attempts t
        WHERE t.assignment_id = $1 ORDER BY t.attempt_no`,
        [assignmentId],
      );
      return rows;
    },

    // Run while the assignment is locked: attempt_no is the next number of this assignment and
    // expires_at = min(started_at + duration, due_at), both from server time.
    async startAttempt(params = {}) {
      const { userId, assignmentId, clientRequestId } = params;
      const {
        rows: [attempt],
      } = await db.query(
        `INSERT INTO learning.learning_assessment_attempts AS t
          (assignment_id, user_id, assessment_id, course_id, attempt_no, client_request_id, started_at, expires_at)
        SELECT asg.id, asg.user_id, asg.assessment_id, asg.course_id,
          coalesce((SELECT max(p.attempt_no) FROM learning.learning_assessment_attempts p
            WHERE p.assignment_id = asg.id), 0) + 1,
          $3, now(), least(now() + a.duration_minutes * interval '1 minute', asg.due_at)
        FROM learning.learning_assessment_assignments asg
        JOIN learning.learning_assessments a ON a.id = asg.assessment_id
        WHERE asg.id = $1 AND asg.user_id = $2
        RETURNING ${ATTEMPT_COLUMNS}`,
        [assignmentId, userId, clientRequestId],
      );
      return attempt;
    },

    // Saved answers in exam order. Purged answers (NULL) are left out.
    async listResponses(params = {}) {
      const { attemptId } = params;
      const { rows } = await db.query(
        `SELECT r.item_id AS "itemId", r.answer AS value, r.media_id AS "mediaId"
        FROM learning.learning_assessment_responses r
        JOIN learning.learning_assessment_items i ON i.id = r.item_id
        JOIN learning.learning_assessment_sections s ON s.id = i.section_id
        WHERE r.attempt_id = $1 AND (jsonb_typeof(r.answer) IN ('string', 'array') OR r.media_id IS NOT NULL)
        ORDER BY s.position, i.position`,
        [attemptId],
      );
      // Text/option answers carry value; recordings of speaking items carry mediaId.
      return rows.map(({ itemId, value, mediaId }) => (mediaId ? { itemId, mediaId } : { itemId, value }));
    },

    // Call inside a transaction: the attempt stays locked until commit. Pass userId to require the owner.
    async lockAttempt(params = {}) {
      const { attemptId, userId = null } = params;
      const {
        rows: [attempt],
      } = await db.query(
        `SELECT ${ATTEMPT_COLUMNS}, t.user_id AS "userId",
          t.assessment_id AS "assessmentId", t.course_id AS "courseId", t.final_graded_at AS "finalGradedAt",
          t.expires_at <= now() AS "timedOut", asg.status AS "assignmentStatus", now() AS now
        FROM learning.learning_assessment_attempts t
        JOIN learning.learning_assessment_assignments asg ON asg.id = t.assignment_id
        WHERE t.id = $1 AND ($2::uuid IS NULL OR t.user_id = $2::uuid)
        FOR UPDATE OF t`,
        [attemptId, userId],
      );
      return attempt;
    },

    // Public item data needed to validate an answer; never the grading key.
    async getItem(params = {}) {
      const { assessmentId, itemId } = params;
      const {
        rows: [item],
      } = await db.query(
        `SELECT i.id, i.section_id AS "sectionId", s.skill, e.type, e.options, e.language_code AS "languageCode"
        FROM learning.learning_assessment_items i
        JOIN learning.learning_assessment_sections s ON s.id = i.section_id
        JOIN learning.learning_exercises e ON e.id = i.exercise_id
        WHERE i.id = $1 AND i.assessment_id = $2`,
        [itemId, assessmentId],
      );
      return item;
    },

    // The learner's assessment recording, and whether another answer already uses it.
    async getAnswerMedia(params = {}) {
      const { userId, mediaId, attemptId, itemId } = params;
      const {
        rows: [media],
      } = await db.query(
        `SELECT m.status, m.expires_at <= clock_timestamp() AS expired,
          EXISTS (SELECT 1 FROM learning.learning_assessment_responses r
            WHERE r.media_id = m.id AND NOT (r.attempt_id = $3 AND r.item_id = $4)) AS "usedElsewhere"
        FROM learning.learning_media_objects m
        WHERE m.id = $1 AND m.owner_id = $2 AND m.purpose = 'assessment'`,
        [mediaId, userId, attemptId, itemId],
      );
      return media;
    },

    // expectedVersion 0 inserts the first answer; otherwise the row must still have that version.
    // Undefined means a version conflict. Existing answers are never overwritten blindly.
    async saveResponse(params = {}) {
      const { attemptId, assessmentId, userId, itemId, value, mediaId = null, expectedVersion } = params;
      // A recording answer stores media_id and no answer; a text/option answer the reverse.
      const answer = value === undefined ? null : JSON.stringify(value);
      const returning = `RETURNING r.attempt_id AS "attemptId", r.item_id AS "itemId", r.version, r.updated_at AS "savedAt"`;
      if (expectedVersion === 0) {
        const {
          rows: [saved],
        } = await db.query(
          `INSERT INTO learning.learning_assessment_responses AS r
            (attempt_id, assessment_id, user_id, item_id, answer, media_id) VALUES ($1, $2, $3, $4, $5::jsonb, $6)
          ON CONFLICT (attempt_id, item_id) DO NOTHING ${returning}`,
          [attemptId, assessmentId, userId, itemId, answer, mediaId],
        );
        return saved;
      }
      const {
        rows: [saved],
      } = await db.query(
        `UPDATE learning.learning_assessment_responses r
        SET answer = $4::jsonb, media_id = $6, version = r.version + 1, updated_at = now()
        WHERE r.attempt_id = $1 AND r.item_id = $2 AND r.user_id = $3 AND r.version = $5 ${returning}`,
        [attemptId, itemId, userId, answer, expectedVersion, mediaId],
      );
      return saved;
    },

    // Server-only: includes grading keys. Points stay text so they are written back exactly.
    async listGradingItems(params = {}) {
      const { attemptId, assessmentId } = params;
      const { rows } = await db.query(
        `SELECT i.id AS "itemId", i.section_id AS "sectionId", s.skill,
          i.points::text AS points, e.type, k.grading, k.normalization_policy AS normalization,
          r.id AS "responseId", r.answer, r.media_id AS "mediaId"
        FROM learning.learning_assessment_items i
        JOIN learning.learning_assessment_sections s ON s.id = i.section_id
        JOIN learning.learning_exercises e ON e.id = i.exercise_id
        LEFT JOIN learning.learning_exercise_keys k ON k.exercise_id = e.id
        LEFT JOIN learning.learning_assessment_responses r ON r.item_id = i.id AND r.attempt_id = $1
        WHERE i.assessment_id = $2
        ORDER BY s.position, i.position`,
        [attemptId, assessmentId],
      );
      return rows;
    },

    // Writes objective_points (scores: [{ responseId, points }]) and one result row per section.
    // Listed sections are graded from objective_points: an item without a response counts 0.
    // Other sections stay pending until a reviewer scores them.
    async submitAttempt(params = {}) {
      const { attemptId, assessmentId, scores, gradedSectionIds } = params;
      if (scores.length) {
        await db.query(
          `UPDATE learning.learning_assessment_responses r SET objective_points = v.points
          FROM unnest($2::uuid[], $3::numeric[]) AS v(id, points)
          WHERE r.id = v.id AND r.attempt_id = $1`,
          [attemptId, scores.map(({ responseId }) => responseId), scores.map(({ points }) => points)],
        );
      }
      await db.query(
        `INSERT INTO learning.learning_assessment_section_results
          (attempt_id, assessment_id, section_id, course_id, score, status)
        SELECT $1, s.assessment_id, s.id, s.course_id, sc.score,
          CASE WHEN sc.score IS NULL THEN 'pending' ELSE 'graded' END
        FROM learning.learning_assessment_sections s
        LEFT JOIN LATERAL (
          SELECT round(coalesce(sum(r.objective_points), 0) * 100 / sum(i.points), 2) AS score
          FROM learning.learning_assessment_items i
          LEFT JOIN learning.learning_assessment_responses r ON r.item_id = i.id AND r.attempt_id = $1
          WHERE i.section_id = s.id
        ) sc ON s.id = ANY($3::uuid[])
        WHERE s.assessment_id = $2`,
        [attemptId, assessmentId, gradedSectionIds],
      );
    },

    // Same formulas as the deferred trigger learning_validate_final_result: module_final averages
    // section scores, periodic weights each section by the sum of its item points. Numbers stay text.
    async summarizeResult(params = {}) {
      const { attemptId } = params;
      const {
        rows: [summary],
      } = await db.query(
        `SELECT a.pass_total::text AS "passTotal",
          a.pass_each_skill::text AS "passEachSkill",
          (SELECT count(*)::int FROM learning.learning_assessment_sections s WHERE s.assessment_id = a.id) AS "sectionCount",
          (SELECT count(*)::int FROM learning.learning_assessment_section_results r
            WHERE r.attempt_id = t.id AND r.status = 'graded') AS "gradedCount",
          (SELECT min(r.score)::text FROM learning.learning_assessment_section_results r
            WHERE r.attempt_id = t.id AND r.status = 'graded') AS "minimumScore",
          CASE WHEN a.kind = 'module_final' THEN
            (SELECT round(avg(r.score), 2)::text FROM learning.learning_assessment_section_results r WHERE r.attempt_id = t.id)
          ELSE (SELECT round(sum(r.score * w.points) / sum(w.points), 2)::text
            FROM learning.learning_assessment_section_results r
            JOIN (SELECT section_id, sum(points) AS points FROM learning.learning_assessment_items
              WHERE assessment_id = a.id GROUP BY section_id) w ON w.section_id = r.section_id
            WHERE r.attempt_id = t.id) END AS "totalScore"
        FROM learning.learning_assessment_attempts t
        JOIN learning.learning_assessments a ON a.id = t.assessment_id
        WHERE t.id = $1`,
        [attemptId],
      );
      return summary;
    },

    // Every call is a new result version. A submit records min(now, expires_at): answers saved
    // before time ran out are what gets graded. A final result restarts the 90-day retention.
    async recordResult(params = {}) {
      const { attemptId, status, totalScore = null, passed = null, submit = false } = params;
      const {
        rows: [attempt],
      } = await db.query(
        `UPDATE learning.learning_assessment_attempts t
        SET status = $2::text,
          submitted_at = CASE WHEN $5::boolean THEN least(now(), t.expires_at) ELSE t.submitted_at END,
          total_score = $3::numeric, passed = $4::boolean,
          final_graded_at = CASE WHEN $2::text = 'graded' THEN now() ELSE t.final_graded_at END,
          purge_after = CASE WHEN $2::text = 'graded' THEN now() + interval '90 days' ELSE t.purge_after END,
          result_version = t.result_version + 1
        WHERE t.id = $1 RETURNING ${ATTEMPT_COLUMNS}`,
        [attemptId, status, totalScore, passed, submit],
      );
      return attempt;
    },

    // One activity per attempt; a reused clientRequestId of another activity raises 23505.
    async recordActivity(params = {}) {
      const { attemptId, clientRequestId } = params;
      await db.query(
        `INSERT INTO learning.learning_activities
          (user_id, course_id, kind, source_id, client_request_id, occurred_at)
        SELECT t.user_id, t.course_id, 'assessment', t.id, $2, t.submitted_at
        FROM learning.learning_assessment_attempts t WHERE t.id = $1
        ON CONFLICT (user_id, kind, source_id) DO NOTHING`,
        [attemptId, clientRequestId],
      );
    },

    // Overdue unfinished attempts, oldest deadline first (index learning_assessment_overdue).
    // Cancelled assignments are left out: their attempts are never submitted on the learner's behalf.
    async listOverdueAttempts(params = {}) {
      const { limit } = params;
      const { rows } = await db.query(
        `SELECT t.id FROM learning.learning_assessment_attempts t
        JOIN learning.learning_assessment_assignments asg ON asg.id = t.assignment_id
        WHERE t.status = 'in_progress' AND t.expires_at <= now() AND asg.status <> 'cancelled'
        ORDER BY t.expires_at, t.id LIMIT $1`,
        [limit],
      );
      return rows.map(({ id }) => id);
    },

    // Attempts past their retention date, oldest first (index learning_assessment_purgeable).
    // purge_after is set only when a result is final, so an attempt still being graded is never listed.
    async listPurgeableAttempts(params = {}) {
      const { limit } = params;
      const { rows } = await db.query(
        `SELECT t.id FROM learning.learning_assessment_attempts t
        WHERE t.purge_after IS NOT NULL AND t.purge_after <= now() AND t.purged_at IS NULL
        ORDER BY t.purge_after, t.id LIMIT $1`,
        [limit],
      );
      return rows.map(({ id }) => id);
    },

    // Drops the learner's answers and the reviewer's written feedback, keeps every score and the row
    // identities: exactly the shape the retention triggers in migration 005 let through. Undefined when
    // another run took the attempt first. Recording files go on the next media-cleanup run, which keeps
    // only files still attached to an unpurged response.
    async purgeAttempt(params = {}) {
      const { attemptId } = params;
      const {
        rows: [attempt],
      } = await db.query(
        `UPDATE learning.learning_assessment_attempts t SET purged_at = now()
        WHERE t.id = $1 AND t.purge_after IS NOT NULL AND t.purge_after <= now() AND t.purged_at IS NULL
        RETURNING t.id`,
        [attemptId],
      );
      if (!attempt) return undefined;
      const { rowCount: responses } = await db.query(
        `UPDATE learning.learning_assessment_responses r
        SET purged_at = now(), answer = NULL, media_id = NULL
        WHERE r.attempt_id = $1 AND r.purged_at IS NULL`,
        [attemptId],
      );
      // change_reason is required and the score history guard only accepts this one for a redaction.
      const { rowCount: feedback } = await db.query(
        `UPDATE learning.learning_rubric_scores s
        SET feedback = NULL, change_reason = 'retention_purge'
        WHERE s.attempt_id = $1 AND s.feedback IS NOT NULL`,
        [attemptId],
      );
      return { responses, feedback };
    },

    // Exam content for the learner in exam order: public exercise fields, the stimulus the exercise points to
    // inside its lesson content, and the saved answer with its version. Never the grading key or transcript.
    async listAttemptContent(params = {}) {
      const { attemptId, assessmentId } = params;
      const { rows } = await db.query(
        `SELECT s.id AS "sectionId", s.skill AS "sectionSkill", s.duration_minutes AS "sectionMinutes",
          i.id AS "itemId", i.points::float8 AS points, e.type, e.skill, e.prompt, e.options,
          e.language_code AS "languageCode",
          (SELECT st FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(l.content->'stimuli') = 'array' THEN l.content->'stimuli' ELSE '[]'::jsonb END
            ) st WHERE e.stimulus_id IS NOT NULL AND st->>'id' = e.stimulus_id::text LIMIT 1) AS stimulus,
          r.answer AS "responseValue", r.media_id AS "responseMediaId", r.version AS "responseVersion"
        FROM learning.learning_assessment_sections s
        JOIN learning.learning_assessment_items i ON i.section_id = s.id
        JOIN learning.learning_exercises e ON e.id = i.exercise_id
        JOIN learning.learning_lessons l ON l.id = e.lesson_id
        LEFT JOIN learning.learning_assessment_responses r ON r.item_id = i.id AND r.attempt_id = $1
        WHERE s.assessment_id = $2
        ORDER BY s.position, i.position`,
        [attemptId, assessmentId],
      );
      return rows;
    },

    async getListeningPolicy(params = {}) {
      const { assessmentId } = params;
      const {
        rows: [row],
      } = await db.query('SELECT listening_policy AS policy FROM learning.learning_assessments WHERE id = $1', [
        assessmentId,
      ]);
      return row?.policy ?? {};
    },

    // Attempt summary and every section of its assessment in exam order; a section score only
    // once that section is graded. Undefined for an unknown attempt.
    // Final result of the assignment: closes it and completes its planner task, if it has one.
    // Called with the attempt locked; the start path locks the assignment but never an existing attempt,
    // so taking the assignment row here cannot deadlock with it.
    async completeAssignment(params = {}) {
      const { assignmentId } = params;
      const {
        rows: [assignment],
      } = await db.query(
        `UPDATE learning.learning_assessment_assignments SET status = 'completed'
        WHERE id = $1 AND status = 'assigned' RETURNING plan_task_id AS "planTaskId"`,
        [assignmentId],
      );
      if (assignment?.planTaskId) {
        await db.query(
          `UPDATE learning.learning_plan_tasks SET status = 'completed', completed_at = now(), version = version + 1
          WHERE id = $1 AND status IN ('scheduled', 'missed')`,
          [assignment.planTaskId],
        );
      }
      return Boolean(assignment);
    },

    async countAttempts(params = {}) {
      const { assignmentId } = params;
      const {
        rows: [row],
      } = await db.query(
        `SELECT count(*)::int AS count FROM learning.learning_assessment_attempts
        WHERE assignment_id = $1 AND status <> 'cancelled'`,
        [assignmentId],
      );
      return row.count;
    },

    async getResult(params = {}) {
      const { attemptId } = params;
      const {
        rows: [attempt],
      } = await db.query(
        `SELECT t.id, t.user_id AS "userId", t.assessment_id AS "assessmentId",
          t.status, t.total_score::float8 AS "totalScore", t.passed, t.assignment_id AS "assignmentId",
          a.kind, asg.status AS "assignmentStatus", latest.id = t.id AS "isLatest", ${ATTEMPT_SUMMARY}
        FROM learning.learning_assessment_attempts t
        JOIN learning.learning_assessments a ON a.id = t.assessment_id
        JOIN learning.learning_assessment_assignments asg ON asg.id = t.assignment_id
        ${LATEST_ATTEMPT}
        WHERE t.id = $1`,
        [attemptId],
      );
      if (!attempt) return undefined;
      const { rows: sections } = await db.query(
        `SELECT s.skill,
          CASE WHEN r.status = 'graded' THEN r.score::float8 END AS score,
          rb.criteria AS "rubricCriteria",
          latest_rs.criteria AS "scoredCriteria",
          latest_rs.feedback AS feedback,
          latest_rs.reviewer_id AS "reviewerId"
        FROM learning.learning_assessment_sections s
        LEFT JOIN learning.learning_assessment_section_results r ON r.section_id = s.id AND r.attempt_id = $1
        LEFT JOIN learning.learning_rubrics rb ON rb.id = s.rubric_id
        LEFT JOIN LATERAL (
          SELECT rs.criteria, rs.feedback, rs.reviewer_id
          FROM learning.learning_rubric_scores rs
          JOIN learning.learning_assessment_responses resp ON resp.id = rs.response_id
          JOIN learning.learning_assessment_items item ON item.id = resp.item_id
          WHERE rs.attempt_id = $1 AND item.section_id = s.id
          ORDER BY rs.version DESC
          LIMIT 1
        ) latest_rs ON r.status = 'graded'
        WHERE s.assessment_id = $2 ORDER BY s.position`,
        [attemptId, attempt.assessmentId],
      );
      return { attempt, sections };
    },

    // An active reviewer with a non-revoked assignment on this attempt.
    async canReview(params = {}) {
      const { attemptId, reviewerId } = params;
      const {
        rows: [access],
      } = await db.query(
        `SELECT
          EXISTS (SELECT 1 FROM learning.learning_review_assignments ra
            WHERE ra.attempt_id = $1 AND ra.reviewer_id = $2 AND ra.status <> 'revoked')
          AND EXISTS (SELECT 1 FROM learning.learning_user_roles ur
            JOIN learning.learning_users u ON u.id = ur.user_id
            WHERE ur.user_id = $2 AND ur.role = 'reviewer' AND u.status = 'active') AS allowed`,
        [attemptId, reviewerId],
      );
      return access.allowed;
    },

    // Undefined unless the account is active.
    async getActiveRoles(params = {}) {
      const { userId } = params;
      const {
        rows: [user],
      } = await db.query(
        `SELECT
          ARRAY(SELECT r.role FROM learning.learning_user_roles r WHERE r.user_id = u.id ORDER BY r.role) AS roles
        FROM learning.learning_users u WHERE u.id = $1 AND u.status = 'active'`,
        [userId],
      );
      return user?.roles;
    },

    async getSection(params = {}) {
      const { assessmentId, courseId, sectionId } = params;
      const {
        rows: [section],
      } = await db.query(
        `SELECT s.id, s.skill, s.rubric_id AS "rubricId"
        FROM learning.learning_assessment_sections s
        WHERE s.id = $1 AND s.assessment_id = $2 AND s.course_id = $3`,
        [sectionId, assessmentId, courseId],
      );
      return section;
    },

    // The single non-revoked assignment of a section (unique index), locked until commit.
    async lockReviewAssignment(params = {}) {
      const { attemptId, sectionId } = params;
      const {
        rows: [review],
      } = await db.query(
        `SELECT ra.id, ra.reviewer_id AS "reviewerId", ra.status
        FROM learning.learning_review_assignments ra
        WHERE ra.attempt_id = $1 AND ra.section_id = $2 AND ra.status <> 'revoked'
        FOR UPDATE`,
        [attemptId, sectionId],
      );
      return review;
    },

    // The row and the scores given under it stay as history.
    async revokeReviewAssignment(params = {}) {
      const { reviewAssignmentId } = params;
      await db.query(`UPDATE learning.learning_review_assignments SET status = 'revoked' WHERE id = $1`, [
        reviewAssignmentId,
      ]);
    },

    async assignReviewer(params = {}) {
      const { attemptId, assessmentId, sectionId, courseId, reviewerId, assignedBy } = params;
      const {
        rows: [review],
      } = await db.query(
        `INSERT INTO learning.learning_review_assignments
          (attempt_id, assessment_id, section_id, course_id, reviewer_id, assigned_by)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [attemptId, assessmentId, sectionId, courseId, reviewerId, assignedBy],
      );
      return review;
    },

    async completeReviewAssignment(params = {}) {
      const { reviewAssignmentId } = params;
      await db.query(
        `UPDATE learning.learning_review_assignments SET status = 'completed'
        WHERE id = $1 AND status = 'assigned'`,
        [reviewAssignmentId],
      );
    },

    async getRubric(params = {}) {
      const { rubricId } = params;
      const {
        rows: [rubric],
      } = await db.query(`SELECT r.id, r.criteria FROM learning.learning_rubrics r WHERE r.id = $1`, [rubricId]);
      return rubric;
    },

    async listRubrics(assessmentId) {
      const { rows } = await db.query(
        `SELECT s.skill, r.criteria FROM learning.learning_assessment_sections s
        JOIN learning.learning_rubrics r ON r.id = s.rubric_id
        WHERE s.assessment_id = $1 ORDER BY s.position`,
        [assessmentId],
      );
      return rows;
    },

    // Items of the section with this attempt's response, if any.
    async listSectionResponses(params = {}) {
      const { attemptId, sectionId } = params;
      const { rows } = await db.query(
        `SELECT i.id AS "itemId", r.id AS "responseId", r.purged_at IS NOT NULL AS purged
        FROM learning.learning_assessment_items i
        LEFT JOIN learning.learning_assessment_responses r ON r.item_id = i.id AND r.attempt_id = $1
        WHERE i.section_id = $2 ORDER BY i.position`,
        [attemptId, sectionId],
      );
      return rows;
    },

    // Latest rubric score version of a response; 0 before the first score.
    async getRubricVersion(params = {}) {
      const { responseId } = params;
      const {
        rows: [latest],
      } = await db.query(
        `SELECT coalesce(max(version), 0)::int AS version
        FROM learning.learning_rubric_scores WHERE response_id = $1`,
        [responseId],
      );
      return latest.version;
    },

    // Append-only: each score is a new version; triggers check rubric, section and score formula.
    async submitRubricScore(params = {}) {
      const {
        responseId,
        attemptId,
        reviewAssignmentId,
        reviewerId,
        rubricId,
        criteria,
        score,
        feedback = null,
        version,
        changeReason,
      } = params;
      const {
        rows: [scored],
      } = await db.query(
        `INSERT INTO learning.learning_rubric_scores
          (response_id, attempt_id, review_assignment_id, reviewer_id, rubric_id, criteria, score, feedback, version, change_reason)
        VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10) RETURNING id, version`,
        [
          responseId,
          attemptId,
          reviewAssignmentId,
          reviewerId,
          rubricId,
          JSON.stringify(criteria),
          score,
          feedback,
          version,
          changeReason,
        ],
      );
      return scored;
    },

    // The section score is the latest rubric version of its response.
    async setSectionScore(params = {}) {
      const { attemptId, sectionId, responseId } = params;
      await db.query(
        `INSERT INTO learning.learning_assessment_section_results AS r
          (attempt_id, assessment_id, section_id, course_id, score, status)
        SELECT $1, s.assessment_id, s.id, s.course_id,
          (SELECT rs.score FROM learning.learning_rubric_scores rs WHERE rs.response_id = $3
            ORDER BY rs.version DESC LIMIT 1), 'graded'
        FROM learning.learning_assessment_sections s WHERE s.id = $2
        ON CONFLICT (attempt_id, section_id) DO UPDATE
        SET score = EXCLUDED.score, status = 'graded', result_version = r.result_version + 1`,
        [attemptId, sectionId, responseId],
      );
    },

    async findOpenReviewRequest(params = {}) {
      const { attemptId } = params;
      const {
        rows: [request],
      } = await db.query(
        `SELECT q.id, q.status, q.reason
        FROM learning.learning_assessment_review_requests q
        WHERE q.attempt_id = $1 AND q.status IN ('pending', 'accepted')`,
        [attemptId],
      );
      return request;
    },

    async requestReview(params = {}) {
      const { attemptId, userId, reason, clientRequestId } = params;
      const {
        rows: [request],
      } = await db.query(
        `INSERT INTO learning.learning_assessment_review_requests
          (attempt_id, user_id, reason, client_request_id) VALUES ($1, $2, $3, $4) RETURNING id, status`,
        [attemptId, userId, reason, clientRequestId],
      );
      return request;
    },

    // Metadata holds IDs and versions only: no tokens, essays, recordings or personal content.
    async audit(params = {}) {
      const { actorId, action, entityType, entityId, metadata = {} } = params;
      await db.query(
        `INSERT INTO learning.learning_audit_events (actor_id, action, entity_type, entity_id, metadata)
        VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [actorId, action, entityType, entityId, JSON.stringify(metadata)],
      );
    },

    // Enqueue pending writing/speaking sections with a rubric and saved response for AI grading.
    async enqueueAiJobs(params = {}) {
      const { attemptId } = params;
      await db.query(
        `INSERT INTO learning.learning_assessment_ai_jobs (attempt_id, section_id)
        SELECT sr.attempt_id, sr.section_id
        FROM learning.learning_assessment_section_results sr
        JOIN learning.learning_assessment_sections s ON s.id = sr.section_id
        WHERE sr.attempt_id = $1
          AND sr.status = 'pending'
          AND s.skill IN ('writing', 'speaking')
          AND s.rubric_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM learning.learning_assessment_items i
            JOIN learning.learning_assessment_responses r ON r.item_id = i.id AND r.attempt_id = sr.attempt_id
            WHERE i.section_id = sr.section_id AND r.purged_at IS NULL
              AND (r.answer IS NOT NULL OR r.media_id IS NOT NULL)
          )
        ON CONFLICT (attempt_id, section_id) DO NOTHING`,
        [attemptId],
      );
    },

    async hasClaimableAiJobs(params = {}) {
      const { attemptId, maxAttempts = 3 } = params;
      const {
        rows: [row],
      } = await db.query(
        `SELECT EXISTS (
          SELECT 1 FROM learning.learning_assessment_ai_jobs j
          JOIN learning.learning_assessment_section_results sr
            ON sr.attempt_id = j.attempt_id AND sr.section_id = j.section_id
          WHERE j.attempt_id = $1
            AND sr.status = 'pending'
            AND j.attempts < $2
            AND (
              (j.status = 'pending' AND (j.locked_until IS NULL OR j.locked_until <= now()))
              OR (j.status = 'processing' AND j.locked_until <= now())
            )
        ) AS claimable`,
        [attemptId, maxAttempts],
      );
      return Boolean(row?.claimable);
    },

    // Claim one pending/expired-lease AI job inside a short transaction and return grading context.
    async claimNextAiJob(params = {}) {
      const { attemptId, leaseSeconds = 90, maxAttempts = 3 } = params;
      const {
        rows: [claimed],
      } = await db.query(
        `WITH next_job AS (
          SELECT j.attempt_id, j.section_id
          FROM learning.learning_assessment_ai_jobs j
          JOIN learning.learning_assessment_section_results sr
            ON sr.attempt_id = j.attempt_id AND sr.section_id = j.section_id
          WHERE j.attempt_id = $1
            AND sr.status = 'pending'
            AND j.attempts < $2
            AND (
              (j.status = 'pending' AND (j.locked_until IS NULL OR j.locked_until <= now()))
              OR (j.status = 'processing' AND j.locked_until <= now())
            )
          ORDER BY j.created_at, j.section_id
          FOR UPDATE OF j SKIP LOCKED
          LIMIT 1
        )
        UPDATE learning.learning_assessment_ai_jobs j
        SET status = 'processing',
            attempts = j.attempts + 1,
            locked_until = now() + ($3::int * interval '1 second'),
            updated_at = now()
        FROM next_job
        WHERE j.attempt_id = next_job.attempt_id AND j.section_id = next_job.section_id
        RETURNING j.attempt_id AS "attemptId", j.section_id AS "sectionId", j.attempts`,
        [attemptId, maxAttempts, leaseSeconds],
      );
      if (!claimed) return null;
      const { rows } = await db.query(
        `SELECT t.id AS "attemptId", t.assessment_id AS "assessmentId", t.course_id AS "courseId",
          t.user_id AS "userId", u.explanation_locale AS "explanationLocale",
          s.id AS "sectionId", s.skill, s.rubric_id AS "rubricId", rb.criteria AS "rubricCriteria",
          i.id AS "itemId", e.prompt, e.language_code AS "languageCode",
          (SELECT st->>'text' FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(l.content->'stimuli') = 'array' THEN l.content->'stimuli' ELSE '[]'::jsonb END
            ) st WHERE e.stimulus_id IS NOT NULL AND st->>'id' = e.stimulus_id::text LIMIT 1) AS "stimulusText",
          r.id AS "responseId", r.answer, r.media_id AS "mediaId", r.purged_at IS NOT NULL AS purged,
          m.storage_key AS "storageKey", m.content_type AS "contentType"
        FROM learning.learning_assessment_attempts t
        JOIN learning.learning_users u ON u.id = t.user_id
        JOIN learning.learning_assessment_sections s ON s.id = $2 AND s.assessment_id = t.assessment_id
        JOIN learning.learning_rubrics rb ON rb.id = s.rubric_id
        JOIN learning.learning_assessment_items i ON i.section_id = s.id
        JOIN learning.learning_exercises e ON e.id = i.exercise_id
        JOIN learning.learning_lessons l ON l.id = e.lesson_id
        LEFT JOIN learning.learning_assessment_responses r ON r.item_id = i.id AND r.attempt_id = t.id
        LEFT JOIN learning.learning_media_objects m ON m.id = r.media_id
        WHERE t.id = $1
        ORDER BY i.position`,
        [claimed.attemptId, claimed.sectionId],
      );
      return { ...claimed, items: rows };
    },

    async completeAiJob(params = {}) {
      const { attemptId, sectionId } = params;
      await db.query(
        `UPDATE learning.learning_assessment_ai_jobs
        SET status = 'completed', locked_until = NULL, last_error = NULL, updated_at = now()
        WHERE attempt_id = $1 AND section_id = $2`,
        [attemptId, sectionId],
      );
    },

    async failAiJob(params = {}) {
      const { attemptId, sectionId, errorText, maxAttempts = 3, retryDelaySeconds = 15 } = params;
      await db.query(
        `UPDATE learning.learning_assessment_ai_jobs
        SET status = CASE WHEN attempts >= $3 THEN 'failed' ELSE 'pending' END,
            locked_until = CASE WHEN attempts >= $3 THEN NULL ELSE now() + ($4::int * interval '1 second') END,
            last_error = left($5, 500),
            updated_at = now()
        WHERE attempt_id = $1 AND section_id = $2`,
        [attemptId, sectionId, maxAttempts, retryDelaySeconds, errorText],
      );
    },

    // Reviewer package: attempt metadata + assigned writing/speaking sections, responses and audio keys.
    async getReviewAttempt(params = {}) {
      const { attemptId } = params;
      const {
        rows: [attempt],
      } = await db.query(
        `SELECT t.id AS "attemptId", t.assessment_id AS "assessmentId", t.user_id AS "userId",
          t.status, t.submitted_at AS "submittedAt"
        FROM learning.learning_assessment_attempts t WHERE t.id = $1`,
        [attemptId],
      );
      return attempt ?? null;
    },

    async listReviewerSections(params = {}) {
      const { attemptId, reviewerId } = params;
      const { rows } = await db.query(
        `SELECT s.id AS "sectionId", s.skill,
          ra.id AS "reviewAssignmentId", ra.status AS "reviewStatus",
          rb.criteria AS "rubricCriteria",
          i.id AS "itemId", e.prompt,
          (SELECT st->>'text' FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(l.content->'stimuli') = 'array' THEN l.content->'stimuli' ELSE '[]'::jsonb END
            ) st WHERE e.stimulus_id IS NOT NULL AND st->>'id' = e.stimulus_id::text LIMIT 1) AS "stimulusText",
          r.id AS "responseId", r.answer, r.media_id AS "mediaId", r.purged_at IS NOT NULL AS purged,
          m.storage_key AS "storageKey",
          coalesce(latest_rs.version, 0)::int AS "currentVersion",
          latest_rs.score::float8 AS "currentScore",
          latest_rs.feedback AS "currentFeedback"
        FROM learning.learning_review_assignments ra
        JOIN learning.learning_assessment_sections s ON s.id = ra.section_id
        JOIN learning.learning_rubrics rb ON rb.id = s.rubric_id
        JOIN learning.learning_assessment_items i ON i.section_id = s.id
        JOIN learning.learning_exercises e ON e.id = i.exercise_id
        JOIN learning.learning_lessons l ON l.id = e.lesson_id
        LEFT JOIN learning.learning_assessment_responses r ON r.item_id = i.id AND r.attempt_id = ra.attempt_id
        LEFT JOIN learning.learning_media_objects m ON m.id = r.media_id
        LEFT JOIN LATERAL (
          SELECT rs.version, rs.score, rs.feedback
          FROM learning.learning_rubric_scores rs
          WHERE rs.response_id = r.id
          ORDER BY rs.version DESC
          LIMIT 1
        ) latest_rs ON r.id IS NOT NULL
        WHERE ra.attempt_id = $1 AND ra.reviewer_id = $2 AND ra.status <> 'revoked'
        ORDER BY s.position, i.position`,
        [attemptId, reviewerId],
      );
      return rows;
    },
  };
}
