import { pathToFileURL } from 'node:url';
import { env } from '../config/env.js';
import { closeDatabase } from '../database/pool.js';
import { createPronunciationGrader, GraderError } from '../integrations/pronunciation-grader.js';
import { getStorage } from '../integrations/storage.js';
import * as pronunciation from '../modules/pronunciation/pronunciation.service.js';
import { logger } from '../shared/logger.js';

// Worker chấm phát âm: process riêng (npm run worker:pronunciation), không chạy trong API server.
// Mỗi vòng: dọn lượt treo/hết hạn audio, nhận lượt 'pending', tải audio, gọi bộ chấm, lưu kết quả,
// xóa audio của lượt đã kết thúc. Bộ chấm 'none' thì chỉ dọn, lượt chờ giữ nguyên 'pending'.

export async function runPronunciationWorkerOnce({
  pool,
  storage = getStorage(),
  grader,
  batchSize = env.PRONUNCIATION_WORKER_BATCH,
  leaseSeconds = env.PRONUNCIATION_WORKER_LEASE_SECONDS,
} = {}) {
  const { claimed, retried, finished } = await pronunciation.claimEvaluations({
    limit: grader.configured ? batchSize : 0,
    leaseSeconds,
    pool,
  });
  const stats = { claimed: claimed.length, completed: 0, retried, failed: finished.length };
  for (const attempt of finished) await pronunciation.releaseMedia({ ...attempt, storage, pool });
  // One at a time: a slow grader call must not hold many leases at once.
  for (const job of claimed) {
    const result = await grade(job, { pool, storage, grader });
    if (!result) continue; // lease lost: another worker owns the attempt now
    if (result.status === 'pending') {
      stats.retried += 1;
      continue;
    }
    stats[result.status === 'completed' ? 'completed' : 'failed'] += 1;
    await pronunciation.releaseMedia({ mediaId: job.mediaId, storageKey: job.storageKey, storage, pool });
  }
  if (Object.values(stats).some(Boolean)) logger.info('pronunciation_worker_tick', stats);
  return stats;
}

async function grade(job, { pool, storage, grader }) {
  const failure = (errorCode, retryable) =>
    pronunciation.recordEvaluationFailure({
      input: {
        attemptId: job.id,
        lease: job.lease,
        errorCode,
        retryable,
        retryCount: job.retryCount,
        mediaExpiresAt: job.mediaExpiresAt,
      },
      pool,
    });
  let evaluation;
  try {
    const audio = await storage.download(job.storageKey);
    if (!audio) return failure('MEDIA_MISSING', false);
    evaluation = await grader.evaluate({
      audio,
      referenceText: job.referenceText,
      languageCode: job.languageCode,
      rubricVersion: job.rubricVersion,
    });
  } catch (error) {
    if (error instanceof GraderError) return failure(error.code, error.retryable);
    // Storage outage or an unexpected bug: retry later, never invent a result.
    logger.error('pronunciation_grading_error', { attemptId: job.id, error: error?.code ?? error?.name });
    return failure('GRADER_UNAVAILABLE', true);
  }
  return pronunciation.saveEvaluation({ input: { attemptId: job.id, lease: job.lease, evaluation }, pool });
}

// Entrypoint: `node src/jobs/pronunciation-worker.js [--once]`.
async function main() {
  const once = process.argv.includes('--once');
  const grader = createPronunciationGrader(env);
  if (!grader.configured) logger.info('pronunciation_grader_not_configured', { grader: grader.name });
  let stopping = false;
  let sleeping;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info('pronunciation_worker_stopping', { signal });
    sleeping?.();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  logger.info('pronunciation_worker_started', { grader: grader.name, once });
  try {
    while (!stopping) {
      try {
        await runPronunciationWorkerOnce({ grader });
      } catch (error) {
        // Metadata only: database/provider errors may carry connection details.
        logger.error('pronunciation_worker_tick_failed', { error: error?.code ?? error?.name });
        if (once) process.exitCode = 1;
      }
      if (once) break;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, env.PRONUNCIATION_WORKER_INTERVAL_MS);
        sleeping = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  } finally {
    await closeDatabase();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
