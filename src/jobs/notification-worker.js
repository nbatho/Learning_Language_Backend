import { pathToFileURL } from 'node:url';
import { env } from '../config/env.js';
import { closeDatabase } from '../database/pool.js';
import { createPushSender, PushError } from '../integrations/push-sender.js';
import * as notifications from '../modules/notifications/notifications.service.js';
import { logger } from '../shared/logger.js';

// Worker gửi nhắc học: process riêng (npm run worker:notifications), không chạy trong API server.
// Mỗi vòng: dispatch event đến hạn (kiểm tra lịch, tùy chọn, giờ yên lặng, giới hạn ngày, tạo delivery),
// nhận delivery, gửi FCM, ghi kết quả/retry, đóng event đã xong. Sender 'none' thì chỉ dọn,
// event chờ giữ nguyên 'pending'.

export async function runNotificationWorkerOnce({
  pool,
  sender,
  batchSize = env.NOTIFICATION_WORKER_BATCH,
  leaseSeconds = env.NOTIFICATION_WORKER_LEASE_SECONDS,
} = {}) {
  const limit = sender.configured ? batchSize : 0;
  const dispatch = await notifications.dispatchEvents({ limit, pool });
  const { claimed, retried, dropped } = await notifications.claimDeliveries({ limit, leaseSeconds, pool });
  const stats = { ...dispatch, claimed: claimed.length, sent: 0, retried, failed: dropped, finalized: 0 };
  // One at a time: leases stay short and FCM sees a steady rate.
  for (const job of claimed) {
    const result = await send(job, { pool, sender });
    if (!result) continue; // lease lost: another worker owns the delivery now
    if (result.status === 'gateway_accepted') stats.sent += 1;
    else stats[result.status === 'pending' ? 'retried' : 'failed'] += 1;
  }
  stats.finalized = (await notifications.finalizeEvents({ pool })).length;
  if (Object.values(stats).some(Boolean)) logger.info('notification_worker_tick', stats);
  return stats;
}

async function send(job, { pool, sender }) {
  const input = {
    deliveryId: job.id,
    deviceId: job.deviceId,
    lease: job.lease,
    retryCount: job.retryCount,
    expiresAt: job.expiresAt,
  };
  try {
    const { messageId } = await sender.send({
      token: job.token,
      collapseKey: job.eventKey,
      ttlSeconds: (new Date(job.expiresAt).getTime() - Date.now()) / 1000,
      data: {
        eventKey: job.eventKey,
        eventId: job.eventId,
        type: job.type,
        taskId: job.taskId,
        userId: job.userId,
        scheduledAt: new Date(job.scheduledAt).toISOString(),
        expiresAt: new Date(job.expiresAt).toISOString(),
      },
    });
    return notifications.recordDeliveryResult({ input: { ...input, messageId }, pool });
  } catch (error) {
    if (error instanceof PushError) {
      const { code: errorCode, retryable, unregistered } = error;
      return notifications.recordDeliveryResult({ input: { ...input, errorCode, retryable, unregistered }, pool });
    }
    // Unexpected bug: retry later, never mark it as sent.
    logger.error('notification_send_error', { deliveryId: job.id, error: error?.code ?? error?.name });
    return notifications.recordDeliveryResult({
      input: { ...input, errorCode: 'PUSH_UNAVAILABLE', retryable: true },
      pool,
    });
  }
}

// Entrypoint: `node src/jobs/notification-worker.js [--once]`.
async function main() {
  const once = process.argv.includes('--once');
  const sender = createPushSender(env);
  if (!sender.configured) logger.info('push_sender_not_configured', { sender: sender.name });
  let stopping = false;
  let sleeping;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info('notification_worker_stopping', { signal });
    sleeping?.();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  logger.info('notification_worker_started', { sender: sender.name, once });
  try {
    while (!stopping) {
      try {
        await runNotificationWorkerOnce({ sender });
      } catch (error) {
        // Metadata only: database/provider errors may carry connection details.
        logger.error('notification_worker_tick_failed', { error: error?.code ?? error?.name });
        if (once) process.exitCode = 1;
      }
      if (once) break;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, env.NOTIFICATION_WORKER_INTERVAL_MS);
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
