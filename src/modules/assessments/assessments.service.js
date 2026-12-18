import { currentCurriculumAudioUrl } from '../../shared/curriculum-audio.js';
import { createHash, randomUUID } from 'node:crypto';
import { createRepository } from './assessments.repository.js';
import { getPool } from '../../database/pool.js';
import { withTransaction } from '../../database/transaction.js';
import { getStorage } from '../../integrations/storage.js';
import { createRequestLog, hashPayload } from '../../shared/idempotency.js';
import { AppError, conflict, forbidden, notFound, validationError } from '../../shared/errors/app-error.js';
import { logger } from '../../shared/logger.js';
import { answerProblem, isAnswered, isCorrect, itemChoices } from './answer-formats.js';
import { AI_INITIAL_SCORE_REASON, AI_REVIEWER_ID, gradeSectionWithAi } from './assessment-grader.js';

const inFlightAiGrading = new Set();

// Đề, phân công, phiên thi, hạn giờ, tự lưu/nộp bài, rubric, người chấm và yêu cầu xem lại.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Lock order in every transaction: assignment → attempt → request receipt → review assignment.

const RESPONSE_SCOPE = 'assessment.response.save';
const SUBMIT_SCOPE = 'assessment.submit';
// docs/database-design.md §6: yêu cầu xem lại trong 7 ngày sau final_graded_at.
export const REVIEW_REQUEST_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
// change_reason is NOT NULL; the first score of a response is not a change.
const INITIAL_SCORE_REASON = 'initial_score';
const RUBRIC_SKILLS = new Set(['writing', 'speaking']);
const SUBMITTED = new Set(['pending_review', 'graded']);
// docs/decisions-pending.md §3 (chốt 26/11/2026): thi lại khi trượt, tối đa 2 lượt cho mỗi assignment.
// Lượt hết giờ vẫn được nộp (job hết giờ) nên vẫn tính; chỉ lượt cancelled không tính.
export const MAX_ATTEMPTS = 2;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const invalidField = (field, message) => validationError('Invalid request data.', [{ field, message }]);
const attemptNotFound = () => notFound('Assessment attempt was not found.');
const versionConflict = () => conflict('This was changed elsewhere. Reload it and try again.');
const idempotencyConflict = () => conflict('This clientRequestId was already used for a different request.');
const assignmentClosed = () => conflict('This assignment is no longer open.');
const notSubmitted = () => conflict('Only submitted attempts can be reviewed.');
const isUniqueViolation = (error, name) => error?.code === '23505' && String(error.constraint ?? '').includes(name);

// The contract takes clientRequestId as a 1–128 character string; the tables store uuid.
// A UUID is kept as sent (lower case). Any other string maps to a stable name-based UUID
// (SHA-1, version 5 layout), so a retry with the same string matches again: no cast error,
// no truncation, and different strings collide only with negligible probability.
function requestUuid(clientRequestId) {
  if (UUID.test(clientRequestId)) return clientRequestId.toLowerCase();
  const bytes = createHash('sha1')
    .update(`learning.client-request:${clientRequestId}`, 'utf8')
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function decodeCursor(cursor) {
  try {
    const { i } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof i === 'string' && UUID.test(i)) return i;
  } catch {
    /* rejected below */
  }
  throw invalidField('query.cursor', 'Invalid cursor');
}

const encodeCursor = (id) => Buffer.from(JSON.stringify({ i: id })).toString('base64url');

async function requireCourseAccess({ userId, courseId }, db) {
  const repository = createRepository(db);
  const access = await repository.getCourseAccess({ userId, courseId });
  if (!access) throw notFound('Course was not found.');
  if (!access.enrolled) throw forbidden('Enroll in this course to take its assessments.');
  if (!access.assessmentEnabled) throw forbidden('Assessments are not enabled for this course.');
}

// Roles are re-read from the database: the account must still be active and hold the role.
async function requireRole({ userId, role }, db) {
  const repository = createRepository(db);
  const roles = await repository.getActiveRoles({ userId });
  if (!roles?.includes(role)) throw forbidden('You do not have permission for this action.');
}

// A failed final result with attempts left opens a new attempt while the assignment is open.
function canRetake({ assignmentStatus, attemptCount, latestAttemptStatus, latestPassed, pastDue }) {
  return (
    assignmentStatus === 'assigned' &&
    !pastDue &&
    latestAttemptStatus === 'graded' &&
    latestPassed === false &&
    attemptCount < MAX_ATTEMPTS
  );
}

function toAssignment({
  attemptCount,
  latestAttemptId,
  latestAttemptStatus,
  latestPassed,
  pastDue,
  latestScore,
  comparisonKey,
  ...assignment
}) {
  return {
    ...assignment,
    attemptCount,
    maxAttempts: MAX_ATTEMPTS,
    latestAttemptId,
    latestAttemptStatus,
    ...(latestScore != null && comparisonKey ? { latestScore: Number(latestScore), comparisonKey } : {}),
    canRetake: canRetake({
      assignmentStatus: assignment.status,
      attemptCount,
      latestAttemptStatus,
      latestPassed,
      pastDue,
    }),
  };
}

function toAttempt(attempt, responses) {
  const { id, assignmentId, status, expiresAt, version } = attempt;
  return { id, assignmentId, status, expiresAt, version, ...(responses ? { responses } : {}) };
}

function formatResultSection(section) {
  const base = { skill: section.skill, score: section.score };
  if (!Array.isArray(section.scoredCriteria) || section.scoredCriteria.length !== 4) {
    return base;
  }
  const defs = Array.isArray(section.rubricCriteria) ? section.rubricCriteria : [];
  const criteriaScores = section.scoredCriteria.map((value, index) => {
    const title =
      typeof defs[index]?.title === 'string' && defs[index].title.trim()
        ? defs[index].title.trim().slice(0, 255)
        : `Tiêu chí ${index + 1}`;
    return { title, score: Number(value), maxScore: 5 };
  });
  const feedback =
    typeof section.feedback === 'string' && section.feedback.trim()
      ? section.feedback.trim().slice(0, 2000)
      : undefined;
  return {
    ...base,
    criteriaScores,
    ...(feedback ? { feedback } : {}),
    gradedBy: section.reviewerId === AI_REVIEWER_ID ? 'ai' : 'reviewer',
  };
}

// totalScore và passed chỉ có khi attempt đã graded; section chưa chấm có score null.
// docs/decisions-pending.md §6 (chốt 26/11/2026): bài cuối mô-đun ẩn mọi điểm với người học tới khi có kết quả cuối;
// bài định kỳ hiện điểm từng section ngay khi chấm xong. Người chấm luôn thấy điểm (learner = false).
export function toResult({ attempt, sections }, { learner = false } = {}) {
  const graded = attempt.status === 'graded';
  const scoresHidden = learner && !graded && attempt.kind === 'module_final';
  return {
    attemptId: attempt.id,
    assignmentId: attempt.assignmentId,
    status: attempt.status,
    totalScore: graded ? attempt.totalScore : null,
    passed: graded ? attempt.passed : null,
    scoresHidden,
    canRetake: Boolean(attempt.isLatest) && canRetake(attempt),
    sections: scoresHidden ? sections.map(({ skill }) => ({ skill, score: null })) : sections.map(formatResultSection),
  };
}

// Đáp án phải đúng dạng của loại câu (answer-formats.js); client không gửi điểm hay đáp án chuẩn.
function validateAnswer(item, value, mediaId) {
  // Speaking answers are a recording (mediaId); every other type answers with value.
  if (item.type === 'speaking') {
    if (value !== undefined || !mediaId) {
      throw invalidField('body.mediaId', 'Speaking answers need the mediaId of an uploaded recording, not value');
    }
    return;
  }
  if (mediaId !== undefined) throw invalidField('body.mediaId', 'Only speaking answers take a recording');
  if (value === undefined) throw invalidField('body.value', 'Required');
  if (!ANSWERABLE_TYPES.has(item.type)) {
    throw validationError('This item type cannot be answered through this endpoint.');
  }
  const problem = answerProblem(item.type, value, itemChoices(item.type, item.options, item.languageCode));
  if (problem) throw invalidField('body.value', problem);
}

// Đúng được trọn item.points, sai/bỏ trống được 0. Section writing/speaking chờ người chấm.
// A section with an item that cannot be graded automatically also stays pending.
// decisions-pending §5 (chốt 26/11/2026): section writing/speaking không có câu trả lời nào được chấm 0 ngay khi
// nộp, để lượt đó vẫn có kết quả cuối; section có ít nhất một câu trả lời vẫn chờ người chấm.
function gradeObjective(items) {
  const scores = [];
  const sections = new Map();
  const essays = new Map();
  for (const item of items) {
    if (RUBRIC_SKILLS.has(item.skill)) {
      sections.set(item.sectionId, false);
      essays.set(item.sectionId, (essays.get(item.sectionId) ?? false) || isAnswered(item));
      continue;
    }
    const correct = isCorrect(item);
    if (correct === null) {
      // Khóa chấm sai định dạng (answer-formats.js): giữ section ở pending thay vì đoán điểm.
      sections.set(item.sectionId, false);
      continue;
    }
    if (!sections.has(item.sectionId)) sections.set(item.sectionId, true);
    if (item.responseId) scores.push({ responseId: item.responseId, points: correct ? item.points : '0' });
  }
  const blankEssays = [...essays].filter(([, answered]) => !answered).map(([id]) => id);
  return {
    scores,
    gradedSectionIds: [...[...sections].filter(([, gradable]) => gradable).map(([id]) => id), ...blankEssays],
  };
}

// Tổng hợp theo đúng trigger: module_final lấy trung bình section, periodic lấy trung bình có
// trọng số theo tổng points. passed cần đạt cả pass_total và pass_each_skill.
async function recordResult({ attemptId, submit = false }, db) {
  const repository = createRepository(db);
  const summary = await repository.summarizeResult({ attemptId });
  const graded = summary.sectionCount > 0 && summary.gradedCount === summary.sectionCount;
  const passed = graded
    ? Number(summary.totalScore) >= Number(summary.passTotal) &&
      Number(summary.minimumScore) >= Number(summary.passEachSkill)
    : null;
  const attempt = await repository.recordResult({
    attemptId,
    status: graded ? 'graded' : 'pending_review',
    totalScore: graded ? summary.totalScore : null,
    passed,
    submit,
  });
  // decisions-pending §4 (chốt 26/11/2026): assignment `completed` khi có kết quả cuối của nó, tức là đạt hoặc
  // đã hết lượt thi lại; task planner tương ứng hoàn thành cùng lúc.
  if (graded && (passed || (await repository.countAttempts({ assignmentId: attempt.assignmentId })) >= MAX_ATTEMPTS)) {
    await repository.completeAssignment({ assignmentId: attempt.assignmentId });
  }
  return attempt;
}

// Rubric criteria are stored in order; each needs a UUID (a string or { id }) to match criterionId.
function orderCriteria(rubricCriteria, criteria) {
  const ids = (Array.isArray(rubricCriteria) ? rubricCriteria : []).map((criterion) =>
    typeof criterion === 'string' ? criterion : criterion?.id,
  );
  if (ids.length !== 4 || !ids.every((id) => typeof id === 'string' && UUID.test(id))) {
    // Unreachable since migration 023: the trigger learning_rubric_validate requires four distinct
    // criterion UUIDs on insert, and it backfilled the rubrics imported before that. Kept as a guard
    // in case a database predates the migration or has the trigger disabled.
    throw conflict('This rubric has no criterion IDs to score against.');
  }
  const scores = new Map(criteria.map(({ criterionId, score }) => [criterionId.toLowerCase(), score]));
  if (ids.some((id) => !scores.has(id.toLowerCase()))) {
    throw invalidField('body.criteria', 'Use the four criterion IDs of the section rubric');
  }
  return ids.map((id) => scores.get(id.toLowerCase()));
}

async function publicRubrics(repository, assessmentId) {
  const rows = await repository.listRubrics(assessmentId);
  return rows.map(({ skill, criteria }) => ({
    skill,
    criteria: criteria.flatMap((criterion) => {
      if (typeof criterion?.title !== 'string' || !criterion.title.trim()) return [];
      const { title, description, levels } = criterion;
      return [
        {
          title: title.trim().slice(0, 255),
          ...(typeof description === 'string' && description.trim()
            ? { description: description.trim().slice(0, 2000) }
            : {}),
          ...(Array.isArray(levels) &&
          levels.length === 6 &&
          levels.every((level) => typeof level === 'string' && level.trim())
            ? { levels: levels.map((level) => level.trim().slice(0, 2000)) }
            : {}),
        },
      ];
    }),
  }));
}

// Liệt kê đề được phép xem.
export async function listAssessments({ user, input } = {}) {
  const repository = createRepository();
  const { courseId, limit = 20, cursor } = input.query;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw invalidField('query.limit', 'Must be an integer from 1 to 100');
  const afterId = cursor ? decodeCursor(cursor) : null;

  await requireCourseAccess({ userId: user.id, courseId });
  const page = await repository.listAssessments({ courseId, afterId, limit });
  if (!page) throw invalidField('query.cursor', 'Invalid cursor');
  return { items: page.items, nextCursor: page.next ? encodeCursor(page.next) : null };
}

// Lấy cấu trúc đề theo quyền và trạng thái.
export async function getAssessment({ user, input } = {}) {
  const repository = createRepository();
  const { assessmentId } = input.params;

  // Draft, archived and unapproved revisions are indistinguishable from missing ones.
  const assessment = await repository.getAssessment({ assessmentId });
  if (!assessment) throw notFound('Assessment was not found.');
  await requireCourseAccess({ userId: user.id, courseId: assessment.courseId });
  // Chỉ metadata: nội dung đề chỉ mở qua getAttemptContent khi đã bắt đầu lượt làm.
  return assessment;
}

// Mọi loại câu đều trả lời được qua saveResponse (speaking bằng mediaId bản ghi âm).
const ANSWERABLE_TYPES = new Set([
  'multiple_choice',
  'true_false_not_given',
  'ordering',
  'matching',
  'short_answer',
  'writing',
  'speaking',
]);

// Nội dung đề của lượt đang làm: section, câu hỏi (prompt/options/stimulus), đáp án đã lưu kèm version để
// app tự lưu tiếp sau khi mở lại. Chỉ chủ lượt, chỉ khi in_progress và còn giờ; không bao giờ trả khóa chấm,
// transcript hay guidance. Nộp bài xong thì đề đóng lại.
export async function getAttemptContent({ user, input } = {}) {
  const { attemptId } = input.params;
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    const attempt = await repository.lockAttempt({ attemptId, userId: user.id });
    if (!attempt) throw attemptNotFound();
    if (attempt.assignmentStatus === 'cancelled') throw assignmentClosed();
    if (attempt.status !== 'in_progress') throw conflict('The exam content closes once the attempt is submitted.');
    if (attempt.timedOut) throw conflict('Time is up. Submit the attempt to record the saved answers.');
    await requireCourseAccess({ userId: user.id, courseId: attempt.courseId }, client);

    const rows = await repository.listAttemptContent({ attemptId, assessmentId: attempt.assessmentId });
    const policy = await repository.getListeningPolicy({ assessmentId: attempt.assessmentId });
    const sections = [];
    for (const row of rows) {
      let section = sections.at(-1);
      if (section?.id !== row.sectionId) {
        section = { id: row.sectionId, skill: row.sectionSkill, durationMinutes: row.sectionMinutes, items: [] };
        sections.push(section);
      }
      section.items.push(contentItem(row));
    }
    return {
      attemptId: attempt.id,
      assessmentId: attempt.assessmentId,
      expiresAt: attempt.expiresAt,
      listeningMaxPlays: Number.isInteger(policy.maxPlays) && policy.maxPlays >= 0 ? policy.maxPlays : null,
      sections,
      rubrics: await publicRubrics(repository, attempt.assessmentId),
    };
  });
}

function savedResponse(row) {
  const value = row.responseValue;
  const hasValue = typeof value === 'string' || (value !== null && typeof value === 'object');
  if (hasValue) return { value: row.responseValue, version: row.responseVersion };
  if (row.responseMediaId) return { mediaId: row.responseMediaId, version: row.responseVersion };
  return null;
}

function contentItem(row) {
  const item = {
    id: row.itemId,
    type: row.type,
    skill: row.skill,
    points: row.points,
    answerable: ANSWERABLE_TYPES.has(row.type),
    prompt: row.prompt,
    // matching adds prompts (the left column); true_false_not_given without options gets the three standard ones.
    ...itemChoices(row.type, row.options, row.languageCode),
    response: savedResponse(row),
  };
  // Same public stimulus shape as lessons: text, or a media URL; transcripts stay on the server.
  const stimulus = row.stimulus;
  if (stimulus?.type === 'text' && typeof stimulus.text === 'string') {
    item.stimulus = { type: 'text', text: stimulus.text };
  } else if (['audio', 'image'].includes(stimulus?.type)) {
    const mediaUrl = currentCurriculumAudioUrl(stimulus.mediaUrl ?? stimulus.mediaPath);
    if (typeof mediaUrl === 'string' && mediaUrl) item.stimulus = { type: stimulus.type, mediaUrl };
  }
  return item;
}

// Liệt kê bài kiểm tra được giao.
// Trạng thái là của assignment (assigned/cancelled/completed), không suy ra từ attempt hay hạn nộp.
// canRetake/latestAttemptId cho app mở kết quả hoặc nút thi lại mà không phải tự nhớ attemptId.
export async function listAssignments({ user, input } = {}) {
  const repository = createRepository();
  return (await repository.listAssignments({ userId: user.id })).map(toAssignment);
}

// Mở phiên thi với hạn giờ do server tính.
export async function startAttempt({ user, input } = {}) {
  // UUIDs are compared in JavaScript below; the database returns them in lower case.
  const assignmentId = input.params.assignmentId.toLowerCase();
  const clientRequestId = requestUuid(input.body.clientRequestId);
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      // The assignment lock serializes starts: attempt_no and the single unfinished attempt stay consistent.
      const assignment = await repository.lockAssignment({ userId: user.id, assignmentId });
      if (!assignment) throw notFound('Assessment assignment was not found.');
      // A retry replays the attempt it created, whatever its current state.
      const previous = await repository.findAttemptByRequest({ userId: user.id, clientRequestId });
      if (previous) {
        if (previous.assignmentId !== assignmentId) throw idempotencyConflict();
        return toAttempt(previous, await repository.listResponses({ attemptId: previous.id }));
      }
      await requireCourseAccess({ userId: user.id, courseId: assignment.courseId }, client);
      if (assignment.status !== 'assigned') throw assignmentClosed();

      const attempts = await repository.listAttempts({ assignmentId });
      const unfinished = attempts.find((attempt) => attempt.status === 'in_progress');
      // Lượt đang làm được mở lại (kèm đáp án đã lưu) thay vì tạo lượt mới.
      if (unfinished && !unfinished.timedOut) {
        return toAttempt(unfinished, await repository.listResponses({ attemptId: unfinished.id }));
      }
      if (unfinished) {
        throw new AppError(409, 'The previous attempt timed out. Submit it to record the saved answers.', [
          { field: 'attempt.expiresAt', message: 'The attempt has reached its deadline.' },
        ]);
      }
      const latest = attempts.at(-1);
      if (latest) {
        // Thi lại (decisions-pending §3): chỉ sau kết quả cuối không đạt, còn lượt; hạn mở/đóng kiểm tra bên dưới.
        if (latest.status === 'pending_review') throw conflict('The previous attempt is still being graded.');
        if (latest.passed) throw conflict('This assignment has already been passed.');
        if (attempts.filter((attempt) => attempt.status !== 'cancelled').length >= MAX_ATTEMPTS) {
          throw conflict('No attempts are left for this assignment.');
        }
      }
      if (!assignment.assessmentAvailable) throw conflict('This assessment is no longer published.');
      if (assignment.notYetOpen) throw conflict('This assignment is not open yet.');
      if (assignment.pastDue) throw conflict('This assignment is past its due time.');
      const attempt = await repository.startAttempt({ userId: user.id, assignmentId, clientRequestId });
      return toAttempt(attempt, []);
    });
  } catch (error) {
    // Same clientRequestId racing on another assignment: the unique index wins.
    if (isUniqueViolation(error, 'client_request_id')) throw idempotencyConflict();
    throw error;
  }
}

// Tự lưu câu trả lời theo version và quyền sở hữu.
// expectedVersion là response.version: 0 cho lần lưu đầu của câu, sau đó là version vừa nhận.
// clientRequestId được ghi bền vững ở learning_requests: cùng id và cùng nội dung trả lại kết quả cũ.
export async function saveResponse({ user, input } = {}) {
  const { attemptId, itemId } = input.params;
  const { value, expectedVersion } = input.body;
  const mediaId = input.body.mediaId?.toLowerCase();
  const clientRequestId = requestUuid(input.body.clientRequestId);
  // mediaId joins the hash only for recordings, so receipts of text/option answers keep matching.
  const payloadHash = hashPayload(
    mediaId === undefined
      ? { attemptId, itemId, value, expectedVersion }
      : { attemptId, itemId, mediaId, expectedVersion },
  );
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    // Locking the attempt serializes autosave with submit and with other devices.
    const attempt = await repository.lockAttempt({ attemptId, userId: user.id });
    if (!attempt) throw attemptNotFound();
    const requests = createRequestLog(client);
    const previous = await requests.claim({
      userId: user.id,
      scope: RESPONSE_SCOPE,
      requestId: clientRequestId,
      payloadHash,
      onConflict: idempotencyConflict,
    });

    if (previous !== null) return previous;
    if (attempt.assignmentStatus === 'cancelled') throw assignmentClosed();
    if (attempt.status !== 'in_progress') throw conflict('Answers can no longer change after submission.');
    if (attempt.timedOut) throw conflict('Time is up; answers can no longer change.');
    const item = await repository.getItem({ assessmentId: attempt.assessmentId, itemId });
    if (!item) throw notFound('Item is not part of this assessment.');
    validateAnswer(item, value, mediaId);
    if (mediaId !== undefined) {
      // Checked here for clear errors; the response trigger and foreign key enforce the same rules.
      const media = await repository.getAnswerMedia({ userId: user.id, mediaId, attemptId, itemId });
      if (!media) throw notFound('Recording was not found.');
      if (media.status !== 'ready') throw conflict('Recording upload is not complete.');
      if (media.expired) throw conflict('Recording upload has expired.');
      if (media.usedElsewhere) throw conflict('This recording was already used for another answer.');
    }
    const saved = await repository.saveResponse({
      attemptId,
      assessmentId: attempt.assessmentId,
      userId: user.id,
      itemId,
      value,
      mediaId,
      expectedVersion,
    });
    if (!saved) throw versionConflict();
    await requests.save({ userId: user.id, scope: RESPONSE_SCOPE, requestId: clientRequestId, response: saved });
    return saved;
  });
}

// Nộp bài, chấm phần khách quan và kích hoạt chấm AI cho phần tự luận (nếu bật).
// Nộp lặp (cùng hoặc khác clientRequestId) trả trạng thái hiện tại, không chấm hay ghi sự kiện lần nữa.
// Hết giờ: chỉ chốt các câu đã lưu trước expires_at (docs/database-design.md §6); submitted_at = expires_at.
export async function submitAttempt({ user, input, aiClient, aiGradingEnabled = false } = {}) {
  const { attemptId } = input.params;
  const clientRequestId = requestUuid(input.body.clientRequestId);
  const pool = getPool();
  const storage = getStorage();
  let result;
  try {
    result = await withTransaction(async (client) => {
      const repository = createRepository(client);
      const attempt = await repository.lockAttempt({ attemptId, userId: user.id });
      if (!attempt) throw attemptNotFound();
      const requests = createRequestLog(client);
      const previous = await requests.claim({
        userId: user.id,
        scope: SUBMIT_SCOPE,
        requestId: clientRequestId,
        payloadHash: hashPayload({ attemptId }),
        onConflict: idempotencyConflict,
      });

      if (previous !== null || SUBMITTED.has(attempt.status)) {
        return toAttempt(attempt, await repository.listResponses({ attemptId }));
      }
      if (attempt.status !== 'in_progress') throw conflict('This attempt can no longer be submitted.');
      if (attempt.assignmentStatus === 'cancelled') throw assignmentClosed();

      const submitted = await finalizeAttempt(
        { attemptId, assessmentId: attempt.assessmentId, clientRequestId },
        client,
      );
      return toAttempt(submitted, await repository.listResponses({ attemptId }));
    });
  } catch (error) {
    // The clientRequestId already belongs to another learning activity.
    if (isUniqueViolation(error, 'client_request_id')) throw idempotencyConflict();
    throw error;
  }
  if (result.status === 'pending_review' && aiGradingEnabled && aiClient?.isConfigured?.()) {
    scheduleAiGrading({ attemptId, aiClient, storage, pool });
  }
  return result;
}

// Chấm phần khách quan, ghi kết quả, activity và đưa các phần viết/nói vào hàng đợi chấm AI.
// Dùng chung cho nộp tay và job hết giờ để hai đường chấm không bao giờ lệch nhau.
async function finalizeAttempt({ attemptId, assessmentId, clientRequestId }, db) {
  const repository = createRepository(db);
  const { scores, gradedSectionIds } = gradeObjective(await repository.listGradingItems({ attemptId, assessmentId }));
  await repository.submitAttempt({ attemptId, assessmentId, scores, gradedSectionIds });
  const submitted = await recordResult({ attemptId, submit: true }, db);
  await repository.recordActivity({ attemptId, clientRequestId });
  if (submitted.status === 'pending_review') {
    await repository.enqueueAiJobs({ attemptId });
  }
  return submitted;
}

export function scheduleAiGrading({ attemptId, aiClient, storage = getStorage(), pool = getPool() }) {
  if (!aiClient?.isConfigured?.() || inFlightAiGrading.has(attemptId)) return;
  inFlightAiGrading.add(attemptId);
  void gradeAttemptWithAi({ attemptId, aiClient, storage, pool })
    .catch((error) => {
      logger.error('assessment_ai_grading_unhandled', { attemptId, error: error?.code ?? error?.name });
    })
    .finally(() => {
      inFlightAiGrading.delete(attemptId);
    });
}

// Chấm các section viết/nói còn pending của một attempt bằng Gemini AI ngoài transaction,
// sau đó ghi rubric score, section result và kết quả tổng hợp trong transaction ngắn.
export async function gradeAttemptWithAi({ attemptId, aiClient, storage = getStorage(), pool = getPool() }) {
  if (!aiClient?.isConfigured?.()) return { graded: 0, failed: 0 };
  let graded = 0;
  let failed = 0;
  while (true) {
    const job = await withTransaction((client) => createRepository(client).claimNextAiJob({ attemptId }), pool);
    if (!job) break;
    const { sectionId, items } = job;
    try {
      if (items.length !== 1 || !items[0].responseId || items[0].purged) {
        await createRepository(pool).completeAiJob({ attemptId, sectionId });
        continue;
      }
      const target = items[0];
      let audioBuffer = null;
      if (target.skill === 'speaking') {
        if (!target.storageKey) throw new Error('Missing speaking audio storage key.');
        audioBuffer = await storage.download(target.storageKey);
        if (!audioBuffer || audioBuffer.length === 0) throw new Error('Speaking audio recording is unavailable.');
      }
      const answerText = typeof target.answer === 'string' ? target.answer : '';
      const aiResult = await gradeSectionWithAi({
        skill: target.skill,
        languageCode: target.languageCode,
        prompt: target.prompt,
        stimulusText: target.stimulusText,
        rubricCriteria: target.rubricCriteria,
        answerText,
        audioBuffer,
        audioMimeType: target.contentType || 'audio/wav',
        explanationLocale: target.explanationLocale,
        aiClient,
      });

      const saved = await withTransaction(async (client) => {
        const repository = createRepository(client);
        const attempt = await repository.lockAttempt({ attemptId });
        if (!attempt || !SUBMITTED.has(attempt.status)) {
          await repository.completeAiJob({ attemptId, sectionId });
          return false;
        }
        const existingReview = await repository.lockReviewAssignment({ attemptId, sectionId });
        const currentVersion = await repository.getRubricVersion({ responseId: target.responseId });
        if (existingReview || currentVersion > 0) {
          await repository.completeAiJob({ attemptId, sectionId });
          return false;
        }
        const review = await repository.assignReviewer({
          attemptId,
          assessmentId: target.assessmentId,
          sectionId,
          courseId: target.courseId,
          reviewerId: AI_REVIEWER_ID,
          assignedBy: AI_REVIEWER_ID,
        });
        const scored = await repository.submitRubricScore({
          responseId: target.responseId,
          attemptId,
          reviewAssignmentId: review.id,
          reviewerId: AI_REVIEWER_ID,
          rubricId: target.rubricId,
          criteria: aiResult.criteria,
          score: aiResult.score,
          feedback: aiResult.feedback,
          version: 1,
          changeReason: AI_INITIAL_SCORE_REASON,
        });
        await repository.completeReviewAssignment({ reviewAssignmentId: review.id });
        await repository.setSectionScore({ attemptId, sectionId, responseId: target.responseId });
        await recordResult({ attemptId }, client);
        await repository.audit({
          actorId: AI_REVIEWER_ID,
          action: 'assessment.ai_rubric_scored',
          entityType: 'assessment_attempt',
          entityId: attemptId,
          metadata: {
            sectionId,
            reviewAssignmentId: review.id,
            rubricScoreId: scored.id,
            version: scored.version,
            model: aiResult.model,
          },
        });
        await repository.completeAiJob({ attemptId, sectionId });
        return true;
      }, pool);
      if (saved) graded += 1;
    } catch (error) {
      failed += 1;
      logger.error('assessment_ai_grading_failed', {
        attemptId,
        sectionId,
        error: error?.code ?? error?.name ?? 'UNKNOWN',
      });
      await createRepository(pool).failAiJob({
        attemptId,
        sectionId,
        errorText: String(error?.code ?? error?.message ?? 'AI grading failed'),
      });
    }
  }
  return { graded, failed };
}

// Job hết giờ (src/jobs/assessment-expiry.js): nộp thay các lượt in_progress đã quá expires_at mà người học
// không nộp. Chỉ chốt đáp án đã lưu (lưu sau expires_at đã bị chặn), submitted_at = expires_at, giống nộp tay
// sau khi hết giờ. Mỗi lượt một transaction; lượt lỗi được ghi log và bỏ qua để không chặn các lượt khác.
// Assignment đã hủy không được nộp thay (giống submitAttempt). Trả { submitted, failed }.
export async function expireOverdueAttempts({ limit = 100, pool } = {}) {
  const candidates = await createRepository(pool).listOverdueAttempts({ limit });
  let submitted = 0;
  let failed = 0;
  for (const attemptId of candidates) {
    try {
      const done = await withTransaction(async (client) => {
        const repository = createRepository(client);
        // Re-check under the row lock: the learner or another job run may have submitted it meanwhile.
        const attempt = await repository.lockAttempt({ attemptId });
        if (!attempt || attempt.status !== 'in_progress' || !attempt.timedOut) return false;
        if (attempt.assignmentStatus === 'cancelled') return false;
        // Stable per attempt, so the learning activity is never recorded twice.
        const clientRequestId = requestUuid(`assessment.expiry:${attemptId}`);
        await finalizeAttempt({ attemptId, assessmentId: attempt.assessmentId, clientRequestId }, client);
        return true;
      }, pool);
      if (done) submitted += 1;
    } catch (error) {
      failed += 1;
      logger.error('assessment_expiry_failed', { attemptId, error: error?.code ?? error?.name });
    }
  }
  return { submitted, failed };
}

// Job dọn theo hạn giữ dữ liệu (src/jobs/assessment-purge.js): hết 90 ngày kể từ kết quả cuối
// (purge_after trong migration 003) thì xóa bài viết, bỏ liên kết bản ghi âm và xóa nhận xét của người
// chấm; điểm, trạng thái và mọi bản ghi vẫn giữ. Mỗi lượt một transaction; lượt lỗi được ghi log và bỏ
// qua. Chạy lại không đổi gì vì purged_at đã được đặt. Trả { purged, failed }.
export async function purgeExpiredAttempts({ limit = 100, pool } = {}) {
  const candidates = await createRepository(pool).listPurgeableAttempts({ limit });
  let purged = 0;
  let failed = 0;
  for (const attemptId of candidates) {
    try {
      // The UPDATE in purgeAttempt is the lock: another run that got there first gets no row back.
      const done = await withTransaction((client) => createRepository(client).purgeAttempt({ attemptId }), pool);
      if (done) purged += 1;
    } catch (error) {
      failed += 1;
      logger.error('assessment_purge_failed', { attemptId, error: error?.code ?? error?.name });
    }
  }
  return { purged, failed };
}

// Lấy kết quả theo chính sách công bố (xem toResult).
export async function getResult({ user, input, aiClient, aiGradingEnabled = false } = {}) {
  const repository = createRepository();
  const { attemptId } = input.params;

  const result = await repository.getResult({ attemptId });
  // Chủ bài hoặc người chấm đang được phân công trên chính attempt này; người khác coi như không tồn tại.
  if (
    !result ||
    (result.attempt.userId !== user.id && !(await repository.canReview({ attemptId, reviewerId: user.id })))
  ) {
    throw attemptNotFound();
  }
  if (
    result.attempt.status === 'pending_review' &&
    aiGradingEnabled &&
    aiClient?.isConfigured?.() &&
    (await repository.hasClaimableAiJobs({ attemptId }))
  ) {
    scheduleAiGrading({ attemptId, aiClient, storage: getStorage(), pool: getPool() });
  }
  return {
    ...toResult(result, { learner: result.attempt.userId === user.id }),
    rubrics: await publicRubrics(repository, result.attempt.assessmentId),
  };
}

function formatReviewRubric(criteria) {
  return (Array.isArray(criteria) ? criteria : []).slice(0, 4).map((criterion, index) => {
    const id = typeof criterion === 'string' ? criterion : criterion?.id;
    const title =
      typeof criterion?.title === 'string' && criterion.title.trim()
        ? criterion.title.trim().slice(0, 255)
        : `Tiêu chí ${index + 1}`;
    const description =
      typeof criterion?.description === 'string' && criterion.description.trim()
        ? criterion.description.trim().slice(0, 2000)
        : undefined;
    const levels =
      Array.isArray(criterion?.levels) &&
      criterion.levels.length === 6 &&
      criterion.levels.every((level) => typeof level === 'string' && level.trim())
        ? criterion.levels.map((level) => level.trim().slice(0, 2000))
        : undefined;
    return {
      ...(typeof id === 'string' && UUID.test(id) ? { id } : {}),
      title,
      ...(description ? { description } : {}),
      ...(levels ? { levels } : {}),
    };
  });
}

// Đọc bài viết và URL nghe tạm bản ghi âm cho reviewer được phân công (hỗ trợ chấm thủ công & phúc khảo).
export async function getReviewPackage({ user, input, storage = getStorage() } = {}) {
  const repository = createRepository();
  const { attemptId } = input.params;
  await requireRole({ userId: user.id, role: 'reviewer' });
  const attempt = await repository.getReviewAttempt({ attemptId });
  if (!attempt || !SUBMITTED.has(attempt.status) || attempt.userId === user.id) {
    throw attemptNotFound();
  }
  const rows = await repository.listReviewerSections({ attemptId, reviewerId: user.id });
  if (!rows.length) throw attemptNotFound();

  const sectionsMap = new Map();
  for (const row of rows) {
    if (!sectionsMap.has(row.sectionId)) {
      sectionsMap.set(row.sectionId, {
        sectionId: row.sectionId,
        skill: row.skill,
        reviewAssignmentId: row.reviewAssignmentId,
        reviewStatus: row.reviewStatus,
        currentVersion: row.currentVersion,
        currentScore: row.currentScore ?? null,
        currentFeedback: row.currentFeedback ?? null,
        rubric: formatReviewRubric(row.rubricCriteria),
        items: [],
      });
    }
    let audioUrl = null;
    if (row.skill === 'speaking' && row.storageKey && !row.purged && typeof storage?.createDownloadUrl === 'function') {
      try {
        audioUrl = (await storage.createDownloadUrl(row.storageKey, 300))?.url ?? null;
      } catch {
        audioUrl = null;
      }
    }
    sectionsMap.get(row.sectionId).items.push({
      itemId: row.itemId,
      prompt: row.prompt,
      ...(typeof row.stimulusText === 'string' && row.stimulusText.trim() ? { stimulusText: row.stimulusText } : {}),
      responseId: row.responseId ?? null,
      answerText: typeof row.answer === 'string' && !row.purged ? row.answer : null,
      mediaId: row.purged ? null : (row.mediaId ?? null),
      audioUrl,
      purged: Boolean(row.purged),
    });
  }

  return {
    attemptId: attempt.attemptId,
    assessmentId: attempt.assessmentId,
    status: attempt.status,
    submittedAt: attempt.submittedAt ?? null,
    sections: [...sectionsMap.values()],
  };
}

// Phân công người chấm theo phạm vi và quyền.
// Thay người chấm: thu hồi phân công đang hiệu lực (giữ dòng và các điểm đã chấm làm lịch sử) rồi tạo
// phân công mới; điểm cũ vẫn là phiên bản mới nhất cho tới khi người chấm mới chấm lại.
export async function assignReviewer({ user, input } = {}) {
  const { attemptId } = input.params;
  const { sectionId } = input.body;
  // Compared with attempt.userId to block self-review, so normalize the case first.
  const reviewerId = input.body.reviewerId.toLowerCase();
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      // TODO(policy): schema chưa có phạm vi quản trị theo khóa; mọi content_admin đang hoạt động được phân công.
      await requireRole({ userId: user.id, role: 'content_admin' }, client);
      const attempt = await repository.lockAttempt({ attemptId });
      if (!attempt) throw attemptNotFound();
      if (!SUBMITTED.has(attempt.status)) throw notSubmitted();
      const section = await repository.getSection({
        assessmentId: attempt.assessmentId,
        courseId: attempt.courseId,
        sectionId,
      });
      if (!section) throw notFound('Section is not part of this assessment.');
      if (!RUBRIC_SKILLS.has(section.skill) || !section.rubricId) {
        throw validationError('Only writing and speaking sections with a rubric are reviewed.');
      }
      if (reviewerId === attempt.userId) throw conflict('A learner cannot review their own attempt.');
      const reviewerRoles = await repository.getActiveRoles({ userId: reviewerId });
      if (!reviewerRoles?.includes('reviewer')) {
        throw validationError('The reviewer must be an active account with the reviewer role.');
      }
      const current = await repository.lockReviewAssignment({ attemptId, sectionId });
      if (current?.reviewerId === reviewerId) return { success: true };
      if (current) await repository.revokeReviewAssignment({ reviewAssignmentId: current.id });
      const review = await repository.assignReviewer({
        attemptId,
        assessmentId: attempt.assessmentId,
        sectionId,
        courseId: attempt.courseId,
        reviewerId,
        assignedBy: user.id,
      });
      await repository.audit({
        actorId: user.id,
        action: current ? 'assessment.reviewer_replaced' : 'assessment.reviewer_assigned',
        entityType: 'assessment_attempt',
        entityId: attemptId,
        metadata: {
          sectionId,
          reviewAssignmentId: review.id,
          ...(current ? { revokedReviewAssignmentId: current.id } : {}),
        },
      });
      return { success: true };
    });
  } catch (error) {
    if (isUniqueViolation(error, 'learning_one_section_reviewer')) {
      throw conflict('Another reviewer was assigned at the same time. Reload and try again.');
    }
    throw error;
  }
}

// Lưu điểm rubric, section result và audit trong transaction.
// expectedVersion là version rubric mới nhất của response (0 trước lần chấm đầu); mỗi lần chấm thêm một version.
export async function submitRubricScore({ user, input } = {}) {
  const { attemptId } = input.params;
  const { sectionId, criteria, expectedVersion } = input.body;
  const feedback = input.body.feedback?.trim() || null;
  const changeReason = input.body.changeReason?.trim() || null;
  if (criteria.length !== 4 || new Set(criteria.map(({ criterionId }) => criterionId.toLowerCase())).size !== 4) {
    throw invalidField('body.criteria', 'Score each of the four rubric criteria exactly once');
  }
  if (!criteria.every(({ score }) => Number.isInteger(score) && score >= 0 && score <= 5)) {
    throw invalidField('body.criteria', 'Each criterion score must be an integer from 0 to 5');
  }
  return withTransaction(async (client) => {
    const repository = createRepository(client);
    await requireRole({ userId: user.id, role: 'reviewer' }, client);
    const attempt = await repository.lockAttempt({ attemptId });
    if (!attempt) throw attemptNotFound();
    const review = await repository.lockReviewAssignment({ attemptId, sectionId });
    if (!review || review.reviewerId !== user.id || attempt.userId === user.id) {
      throw forbidden('You are not assigned to review this section.');
    }
    if (!SUBMITTED.has(attempt.status)) throw notSubmitted();
    const section = await repository.getSection({
      assessmentId: attempt.assessmentId,
      courseId: attempt.courseId,
      sectionId,
    });
    const ordered = orderCriteria((await repository.getRubric({ rubricId: section.rubricId }))?.criteria, criteria);

    const targets = await repository.listSectionResponses({ attemptId, sectionId });
    if (targets.length !== 1) {
      // TODO(contract): rubric_scores gắn response_id nhưng contract chỉ có sectionId. Section nhiều item cần
      // thêm itemId/responseId vào request và quy tắc gộp điểm section; không lấy câu đầu hay chép điểm cho mọi câu.
      throw conflict('This section has several items; scoring it per item is not supported yet.');
    }
    const [target] = targets;
    if (!target.responseId) throw conflict('The learner saved no answer for this section.');
    if (target.purged) throw conflict('This answer was removed under the retention policy.');
    const current = await repository.getRubricVersion({ responseId: target.responseId });
    if (current !== expectedVersion) throw versionConflict();
    if (current > 0 && !changeReason) throw invalidField('body.changeReason', 'Explain why the score changes');

    // score = sum(criteria) / 20 * 100, kept as an exact integer.
    const score = ordered.reduce((sum, value) => sum + value, 0) * 5;
    const scored = await repository.submitRubricScore({
      responseId: target.responseId,
      attemptId,
      reviewAssignmentId: review.id,
      reviewerId: user.id,
      rubricId: section.rubricId,
      criteria: ordered,
      score,
      feedback,
      version: current + 1,
      changeReason: changeReason ?? INITIAL_SCORE_REASON,
    });
    await repository.completeReviewAssignment({ reviewAssignmentId: review.id });
    await repository.setSectionScore({ attemptId, sectionId, responseId: target.responseId });
    await recordResult({ attemptId }, client);
    await repository.audit({
      actorId: user.id,
      action: current ? 'assessment.rubric_rescored' : 'assessment.rubric_scored',
      entityType: 'assessment_attempt',
      entityId: attemptId,
      metadata: { sectionId, reviewAssignmentId: review.id, rubricScoreId: scored.id, version: scored.version },
    });
    return toResult(await repository.getResult({ attemptId }));
  });
}

// Yêu cầu xem lại kết quả còn trong hạn.
// Contract không có clientRequestId: yêu cầu đang mở cùng lý do được coi là retry và trả lại yêu cầu đó;
// lý do khác trả 409. client_request_id do server sinh, unique index chặn hai yêu cầu đang mở.
export async function requestReview({ user, input } = {}) {
  const { attemptId } = input.params;
  const reason = input.body.reason.trim();
  if (!reason) throw invalidField('body.reason', 'Must not be blank');
  const exists = () => conflict('A review request for this attempt is already open.');
  try {
    return await withTransaction(async (client) => {
      const repository = createRepository(client);
      const attempt = await repository.lockAttempt({ attemptId, userId: user.id });
      if (!attempt) throw attemptNotFound();
      if (attempt.status !== 'graded') throw conflict('Only a final result can be reviewed.');
      // Hạn tính từ final_graded_at; chấm lại hợp lệ đặt lại mốc này.
      if (attempt.now.getTime() > attempt.finalGradedAt.getTime() + REVIEW_REQUEST_DAYS * DAY_MS) {
        throw conflict('The review request period for this result has ended.');
      }
      const open = await repository.findOpenReviewRequest({ attemptId });
      if (open) {
        if (open.reason === reason) return { id: open.id, status: open.status };
        throw exists();
      }
      return repository.requestReview({ attemptId, userId: user.id, reason, clientRequestId: randomUUID() });
    });
  } catch (error) {
    if (isUniqueViolation(error, 'learning_one_open_appeal')) throw exists();
    throw error;
  }
}
