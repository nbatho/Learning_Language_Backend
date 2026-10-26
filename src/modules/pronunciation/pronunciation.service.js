import { randomUUID } from 'node:crypto';
import { withTransaction } from '../../database/transaction.js';
import { getStorage } from '../../integrations/storage.js';
import { createRequestLog, hashPayload, requestUuid } from '../../shared/idempotency.js';
import { AppError, conflict, notFound, notImplemented, unauthorized } from '../../shared/errors/app-error.js';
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

// Liệt kê câu mẫu và audio đã xác nhận.
export async function listTasks({ user, input } = {}) {
  notImplemented('pronunciation.listTasks');
}

// Lấy chi tiết tác vụ phát âm.
export async function getTask({ user, input } = {}) {
  notImplemented('pronunciation.getTask');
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

// Tạo lượt phát âm gắn media đã sẵn sàng.
export async function createAttempt({ user, input } = {}) {
  notImplemented('pronunciation.createAttempt');
}

// Lấy trạng thái và phản hồi của lượt phát âm.
export async function getAttempt({ user, input } = {}) {
  notImplemented('pronunciation.getAttempt');
}

// Liệt kê lịch sử lượt phát âm của người dùng.
export async function listAttempts({ user, input } = {}) {
  notImplemented('pronunciation.listAttempts');
}

// Lưu kết quả từ bộ chấm thật và cập nhật trạng thái.
export async function saveEvaluation({ input } = {}) {
  // TODO: Chỉ adapter/worker được gọi; xác minh phản hồi bộ chấm trước khi lưu.
  notImplemented('pronunciation.saveEvaluation');
}
