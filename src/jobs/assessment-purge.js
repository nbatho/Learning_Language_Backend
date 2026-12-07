import { pathToFileURL } from 'node:url';
import { closeDatabase } from '../database/pool.js';
import * as assessments from '../modules/assessments/assessments.service.js';
import { logger } from '../shared/logger.js';

// Job dọn bài làm hết hạn giữ: chạy một lần rồi thoát (npm run job:assessment-purge), gọi từ cron.
// Xóa bài viết, bỏ liên kết ghi âm và nhận xét của người chấm sau 90 ngày kể từ kết quả cuối; điểm giữ
// nguyên. File ghi âm do job:media-cleanup xóa ở lượt sau, khi không còn câu trả lời nào trỏ tới.
export async function runAssessmentPurgeOnce({ batchSize = 100, pool } = {}) {
  let purged = 0;
  let failed = 0;
  // A short batch means nothing is left. A whole batch that purged nothing is failing on every attempt,
  // so stop instead of listing the same rows again.
  for (;;) {
    const batch = await assessments.purgeExpiredAttempts({ limit: batchSize, pool });
    purged += batch.purged;
    failed += batch.failed;
    if (batch.purged + batch.failed < batchSize || batch.purged === 0) break;
  }
  if (purged || failed) logger.info('assessment_purge_tick', { purged, failed });
  return { purged, failed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { failed } = await runAssessmentPurgeOnce();
    if (failed) process.exitCode = 1;
  } catch (error) {
    // Metadata only: database errors may carry connection details.
    logger.error('assessment_purge_job_failed', { error: error?.code ?? error?.name });
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
