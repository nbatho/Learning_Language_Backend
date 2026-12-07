import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { createPronunciationGrader } from '../integrations/pronunciation-grader.js';
import { createPushSender } from '../integrations/push-sender.js';
import { runPronunciationWorkerOnce } from '../jobs/pronunciation-worker.js';
import { runNotificationWorkerOnce } from '../jobs/notification-worker.js';
import { logger } from '../shared/logger.js';

export const stagingJobsPath = '/internal/staging/jobs';

export function signStagingJob(secret, timestamp) {
  return createHmac('sha256', secret).update(`${stagingJobsPath}:${timestamp}`).digest('hex');
}

export function createStagingJobsRouter({
  config, pool, storage, runPronunciation = runPronunciationWorkerOnce, runNotifications = runNotificationWorkerOnce,
}) {
  const router = Router();
  const grader = createPronunciationGrader(config);
  const sender = createPushSender(config);
  let running = false;

  router.post('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const timestamp = req.get('X-Staging-Job-Timestamp') ?? '';
    const signature = req.get('X-Staging-Job-Signature') ?? '';
    if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
      || !/^[0-9a-f]{64}$/.test(signature)
      || !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(signStagingJob(config.STAGING_SCHEDULER_SECRET, timestamp), 'hex'))) {
      return res.status(401).json({ error: 'Invalid scheduler signature.' });
    }
    if (running) return res.status(202).json({ data: { running: true } });

    running = true;
    try {
      const jobs = [
        ['pronunciation', grader.configured, () => runPronunciation({
          pool, storage, grader, batchSize: 1, leaseSeconds: config.PRONUNCIATION_WORKER_LEASE_SECONDS,
        })],
        ['notifications', sender.configured, () => runNotifications({
          pool, sender, batchSize: Math.min(config.NOTIFICATION_WORKER_BATCH, 5),
          leaseSeconds: config.NOTIFICATION_WORKER_LEASE_SECONDS,
        })],
      ];
      const results = await Promise.allSettled(jobs.map(([, enabled, start]) => enabled ? Promise.resolve().then(start) : null));
      const data = {};
      results.forEach((result, index) => {
        const [job, enabled] = jobs[index];
        if (result.status === 'rejected') {
          logger.error('staging_job_failed', { job, error: result.reason?.code ?? result.reason?.name });
          data[job] = { enabled, failed: true };
        } else {
          data[job] = { enabled, stats: result.value };
        }
      });
      return res.status(results.some((result) => result.status === 'rejected') ? 503 : 200).json({ data });
    } finally {
      running = false;
    }
  });
  return router;
}
