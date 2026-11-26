import { pathToFileURL } from 'node:url';
import { closeDatabase } from '../database/pool.js';
import { getStorage } from '../integrations/storage.js';
import * as pronunciation from '../modules/pronunciation/pronunciation.service.js';
import { logger } from '../shared/logger.js';

// Job dọn file ghi âm trên Supabase Storage: chạy một lần rồi thoát (npm run job:media-cleanup), gọi từ cron.
// Cần SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY và PRONUNCIATION_BUCKET như API.
export async function runMediaCleanupOnce({ batchSize = 100, storage = getStorage(), pool } = {}) {
  let deleted = 0;
  let failed = 0;
  // Stop when a batch is short, or when it deleted nothing (Storage is failing: retry on the next run).
  for (;;) {
    const batch = await pronunciation.cleanupMedia({ limit: batchSize, storage, pool });
    deleted += batch.deleted;
    failed += batch.failed;
    if (!batch.full || batch.deleted === 0) break;
  }
  if (deleted || failed) logger.info('media_cleanup_tick', { deleted, failed });
  return { deleted, failed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { failed } = await runMediaCleanupOnce();
    if (failed) process.exitCode = 1;
  } catch (error) {
    // Metadata only: never the storage key, a signed URL or connection details.
    logger.error('media_cleanup_job_failed', { error: error?.code ?? error?.name });
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
