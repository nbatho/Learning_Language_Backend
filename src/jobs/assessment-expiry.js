import { pathToFileURL } from 'node:url';
import { closeDatabase } from '../database/pool.js';
import * as assessments from '../modules/assessments/assessments.service.js';
import { scheduleRecurringAssessments } from '../modules/planner/planner.service.js';
import { logger } from '../shared/logger.js';

// Job nộp thay bài kiểm tra hết giờ: chạy một lần rồi thoát (npm run job:assessment-expiry), gọi từ cron.
// Người học tự nộp sau khi hết giờ thì API đã chốt; job này xử lý lượt bị bỏ dở không ai nộp.
export async function runAssessmentExpiryOnce({ batchSize = 100, pool } = {}) {
  let submitted = 0;
  let failed = 0;
  // A short batch means nothing overdue is left. Failed attempts stay in_progress and would be listed again,
  // so stop once a whole batch made no progress instead of looping on them.
  for (;;) {
    const batch = await assessments.expireOverdueAttempts({ limit: batchSize, pool });
    submitted += batch.submitted;
    failed += batch.failed;
    if (batch.submitted + batch.failed < batchSize || batch.submitted === 0) break;
  }
  if (submitted || failed) logger.info('assessment_expiry_tick', { submitted, failed });
  return { submitted, failed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { failed } = await runAssessmentExpiryOnce();
    const recurring = await scheduleRecurringAssessments();
    if (failed || recurring.failed) process.exitCode = 1;
  } catch (error) {
    // Metadata only: database errors may carry connection details.
    logger.error('assessment_expiry_job_failed', { error: error?.code ?? error?.name });
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
