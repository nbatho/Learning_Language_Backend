import { randomUUID } from 'node:crypto';
import { withTransaction } from '../../database/transaction.js';
import { getStorage } from '../../integrations/storage.js';
import { createRequestLog, hashPayload, requestUuid } from '../../shared/idempotency.js';
import {
  AppError,
  conflict,
  forbidden,
  notFound,
  notImplemented,
  unauthorized,
  validationError,
} from '../../shared/errors/app-error.js';
import { getAccessibleLesson } from '../exercises/exercises.service.js';
import { isFeatureEnabled } from '../features/feature-catalog.js';
import * as repository from './pronunciation.repository.js';

// Câu mẫu, audio đã xác nhận, tác vụ đánh giá phát âm, trạng thái, phản hồi và lịch sử.

// Giới hạn số audio đang chờ upload của một người dùng, tránh tạo object rác hàng loạt.
const MAX_PENDING_MEDIA = 10;
const FILE_EXTENSIONS = { 'audio/mp4': 'm4a', 'audio/aac': 'aac' };

function toMedia({ id, status, contentType, sizeBytes, durationMs, expiresAt }, uploadUrl = null) {
  return { id, status, contentType, sizeBytes, durationMs, uploadUrl, expiresAt: new Date(expiresAt).toISOString() };
}

// A fresh signed URL while the upload is still possible; retries never reuse an old one.
async function uploadUrlFor(media, storage) {
  if (media.status !== 'pending' || media.expired) return null;
  return (await storage.createUploadUrl(media.storageKey)).url;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalidCursor = () => validationError('Invalid cursor.', [{ field: 'query.cursor', message: 'Invalid cursor' }]);

// Opaque cursor: base64url JSON { i: <last item id> }.
function decodeCursor(cursor) {
  try {
    const { i } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof i === 'string' && UUID.test(i)) return i.toLowerCase();
  } catch {
    /* rejected below */
  }
  throw invalidCursor();
}

const encodeCursor = (id) => Buffer.from(JSON.stringify({ i: id })).toString('base64url');

// Repositories return undefined when the cursor row is not in the listed set.
function toPage(page, toItem) {
  if (!page) throw invalidCursor();
  return { items: page.items.map(toItem), nextCursor: page.next ? encodeCursor(page.next) : null };
}

function toTask({ id, exerciseId, lessonId, courseId, languageCode, referenceText, sampleAudioUrl }) {
  return { id, exerciseId, lessonId, courseId, languageCode, referenceText, sampleAudioUrl };
}

// Chưa có bộ chấm thì mọi trường kết quả là null; điểm tổng lấy từ metrics.overall khi bộ chấm ghi vào.
function toAttempt(attempt) {
  const { id, taskId, mediaId, status, transcript, metrics, wordFeedback, errorCode, createdAt, completedAt } = attempt;
  return {
    id,
    taskId,
    mediaId,
    status,
    transcript,
    score: metrics?.overall ?? null,
    metrics,
    wordFeedback,
    errorCode,
    createdAt: new Date(createdAt).toISOString(),
    completedAt: completedAt ? new Date(completedAt).toISOString() : null,
  };
}

// Bài học phải mở được cho người dùng (đã phát hành, đã ghi danh, qua bài tiên quyết) và bật tính năng phát âm.
async function getPronunciationLesson({ db, lessonId, userId, lock = false }) {
  const lesson = await getAccessibleLesson({ db, lessonId, userId, lock, action: 'practicing pronunciation' });
  if (!isFeatureEnabled('pronunciation', lesson.capabilities, lesson.featureFlags)) {
    throw forbidden('Pronunciation is disabled for this course or language.');
  }
  return lesson;
}

// Liệt kê câu mẫu (đã duyệt) của một bài học theo thứ tự bài tập.
export async function listTasks({ user, input } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  const { lessonId, cursor, limit = 20 } = input.query;
  const afterId = cursor ? decodeCursor(cursor) : null;
  await getPronunciationLesson({ lessonId, userId: user.id });
  return toPage(await repository.listTasks({ lessonId, afterId, limit }), toTask);
}

// Lấy chi tiết câu mẫu; câu chưa duyệt hoặc ngoài quyền học trả 404/403 như bài học.
export async function getTask({ user, input } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  const task = await repository.getTask({ taskId: input.params.taskId });
  if (!task) throw notFound('Pronunciation task was not found.');
  await getPronunciationLesson({ lessonId: task.lessonId, userId: user.id });
  return toTask(task);
}

// Xin upload audio: tạo media 'pending' (hết hạn sau 24h, ghi nhận consent) và trả URL upload có hạn.
// Gửi lại cùng clientRequestId trả lại media cũ kèm URL mới, không tạo thêm object.
export async function createMedia({ user, input, pool, storage = getStorage() } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  // Fail before writing a row that could never be uploaded.
  storage.requireConfigured();
  const { contentType, sizeBytes, durationMs, clientRequestId } = input.body;
  const scope = 'pronunciation.media';
  const requestId = requestUuid(`pronunciation:${scope}:${clientRequestId}`);
  const payloadHash = hashPayload({ contentType, sizeBytes, durationMs });
  const media = await withTransaction(async (client) => {
    const requests = createRequestLog(client);
    const previous = await requests.claim({ userId: user.id, scope, requestId, payloadHash });
    if (previous !== null) return repository.getMedia({ userId: user.id, mediaId: previous.id }, client);
    const pending = await repository.countPendingMedia({ userId: user.id }, client);
    if (pending >= MAX_PENDING_MEDIA)
      throw new AppError(429, 'Too many audio uploads are waiting. Finish or wait for them to expire.');
    const id = randomUUID();
    const created = await repository.insertMedia(
      {
        id,
        userId: user.id,
        storageKey: `${user.id}/${id}.${FILE_EXTENSIONS[contentType]}`,
        contentType,
        sizeBytes,
        durationMs,
      },
      client,
    );
    await requests.save({ userId: user.id, scope, requestId, response: { id } });
    return created;
  }, pool);
  if (!media) throw notFound('Audio upload was not found.');
  // Sign after commit: no Storage call holds the transaction open, and a failed signature is retried with the same request ID.
  return toMedia(media, await uploadUrlFor(media, storage));
}

// Xác nhận upload: đối chiếu object trên Storage với kích thước và loại file đã khai báo.
// Khớp → 'ready' (dùng được cho lượt phát âm); lệch → 'rejected' và xóa object.
// durationMs giữ theo giá trị client khai báo vì server không giải mã audio.
export async function completeMedia({ user, input, pool, storage = getStorage() } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  let rejected = false;
  const media = await withTransaction(async (client) => {
    // The row lock serializes concurrent completes of the same upload.
    const current = await repository.getMedia({ userId: user.id, mediaId: input.params.mediaId, lock: true }, client);
    if (!current) throw notFound('Audio upload was not found.');
    if (current.status === 'ready' || current.status === 'rejected') return current;
    if (current.status === 'deleted' || current.expired) throw conflict('Audio upload has expired.');
    const object = await storage.getObject(current.storageKey);
    if (!object) throw conflict('Audio file has not been uploaded yet.');
    const matches = object.sizeBytes === current.sizeBytes && object.contentType === current.contentType;
    rejected = !matches;
    return repository.setMediaStatus({ mediaId: current.id, status: matches ? 'ready' : 'rejected' }, client);
  }, pool);
  if (rejected) {
    // Best effort: leftovers expire with the media row (cleanup worker in src/jobs, not built yet).
    await storage.remove(media.storageKey).catch(() => {});
  }
  return toMedia(media);
}

// Nộp một bản ghi âm đã 'ready' cho câu mẫu. Lượt mới ở 'pending' chờ bộ chấm; không tạo điểm tại đây.
// Mỗi bản ghi âm chỉ nộp một lần; gửi lại cùng clientRequestId trả lại lượt cũ.
export async function createAttempt({ user, input, pool } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  const taskId = input.body.taskId.toLowerCase();
  const mediaId = input.body.mediaId.toLowerCase();
  const requestId = requestUuid(`pronunciation:attempt:${input.body.clientRequestId}`);
  const payloadHash = hashPayload({ taskId, mediaId });
  const attempt = await withTransaction(async (client) => {
    await repository.lockUser({ userId: user.id }, client);
    const previous = await repository.getAttemptByRequest({ userId: user.id, requestId }, client);
    if (previous) {
      if (previous.payloadHash !== payloadHash) {
        throw conflict('This clientRequestId was used for a different attempt.');
      }
      return previous;
    }
    const task = await repository.getTask({ taskId }, client);
    if (!task) throw notFound('Pronunciation task was not found.');
    const lesson = await getPronunciationLesson({ db: client, lessonId: task.lessonId, userId: user.id, lock: true });
    const media = await repository.getMedia({ userId: user.id, mediaId, lock: true }, client);
    if (!media) throw notFound('Audio upload was not found.');
    if (media.status !== 'ready') throw conflict('Audio upload is not ready.');
    if (media.expired) throw conflict('Audio upload has expired.');
    if (await repository.isMediaUsed({ mediaId }, client)) throw conflict('This recording was already submitted.');
    return repository.insertAttempt(
      { taskId, userId: user.id, courseId: lesson.courseId, mediaId, requestId, payloadHash },
      client,
    );
  }, pool);
  return toAttempt(attempt);
}

// Lấy trạng thái và phản hồi của lượt phát âm; chỉ chủ sở hữu xem được.
export async function getAttempt({ user, input } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  const attempt = await repository.getAttempt({ userId: user.id, attemptId: input.params.attemptId });
  if (!attempt) throw notFound('Pronunciation attempt was not found.');
  return toAttempt(attempt);
}

// Liệt kê lịch sử lượt phát âm của người dùng, mới nhất trước; lọc theo câu mẫu nếu có.
export async function listAttempts({ user, input } = {}) {
  if (!user?.id) throw unauthorized('Authentication is required.');
  const { taskId = null, cursor, limit = 20 } = input.query;
  const afterId = cursor ? decodeCursor(cursor) : null;
  return toPage(await repository.listAttempts({ userId: user.id, taskId, afterId, limit }), toAttempt);
}

// Lưu kết quả từ bộ chấm thật và cập nhật trạng thái.
export async function saveEvaluation({ input } = {}) {
  // TODO: Chỉ adapter/worker được gọi; xác minh phản hồi bộ chấm trước khi lưu.
  notImplemented('pronunciation.saveEvaluation');
}
