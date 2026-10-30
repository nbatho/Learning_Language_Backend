import { pathToFileURL } from 'node:url';
import { closeDatabase } from '../database/pool.js';
import * as games from '../modules/games/games.service.js';
import { logger } from '../shared/logger.js';

// Job chốt phiên trò chơi quá hạn bị bỏ dở: chạy một lần rồi thoát (npm run job:games-expiry), gọi từ cron.
// Phiên người chơi còn mở lại thì API đã tự chốt; job này xử lý phiên không còn request nào chạm vào.
export async function runGamesExpiryOnce({ batchSize = 500, pool } = {}) {
  let total = 0;
  // Small transactions; a short batch means nothing overdue is left.
  for (;;) {
    const expired = await games.expireOverdueSessions({ limit: batchSize, pool });
    total += expired;
    if (expired < batchSize) break;
  }
  if (total) logger.info('games_expiry_tick', { expired: total });
  return total;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runGamesExpiryOnce();
  } catch (error) {
    // Metadata only: database errors may carry connection details.
    logger.error('games_expiry_failed', { error: error?.code ?? error?.name });
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
