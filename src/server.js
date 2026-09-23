import { createApp } from './app.js';
import { env } from './config/env.js';
import { closeDatabase } from './database/pool.js';
import { logger } from './shared/logger.js';

const server = createApp().listen(env.PORT, env.HOST, () => {
  logger.info('server_started', { host: env.HOST, port: env.PORT, environment: env.NODE_ENV });
});

server.on('error', async () => {
  logger.error('server_start_failed');
  await closeDatabase();
  process.exitCode = 1;
});

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info('server_stopping', { signal });
  const timer = setTimeout(() => process.exit(1), 10000);
  timer.unref();
  server.close(async (error) => {
    try {
      await closeDatabase();
      process.exitCode = error ? 1 : 0;
    } catch {
      process.exitCode = 1;
    } finally {
      clearTimeout(timer);
    }
  });
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
