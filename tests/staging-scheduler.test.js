import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { parseEnv } from '../src/config/env.js';
import { createStagingJobsRouter, signStagingJob, stagingJobsPath } from '../src/routes/staging-jobs.js';

const secret = 'a'.repeat(64);
const config = parseEnv({
  STAGING_SCHEDULER_SECRET: secret,
  PRONUNCIATION_GRADER: 'gemini', PRONUNCIATION_AI_API_KEY: 'test-gemini-key',
  PUSH_PROVIDER: 'fcm', FCM_PROJECT_ID: 'test-project', FCM_CLIENT_EMAIL: 'test', FCM_PRIVATE_KEY: 'test',
});

function signed(app, timestamp = String(Math.floor(Date.now() / 1000)), key = secret) {
  return request(app).post(stagingJobsPath)
    .set('X-Staging-Job-Timestamp', timestamp)
    .set('X-Staging-Job-Signature', signStagingJob(key, timestamp));
}

test('scheduler requires a current signature before dispatching either job', async () => {
  const app = express();
  const calls = [];
  app.use(stagingJobsPath, createStagingJobsRouter({
    config,
    runPronunciation: async ({ batchSize }) => { calls.push('pronunciation'); return { batchSize }; },
    runNotifications: async ({ batchSize }) => { calls.push('notifications'); return { batchSize }; },
  }));
  await request(app).post(stagingJobsPath).expect(401);
  await signed(app, undefined, 'b'.repeat(64)).expect(401);
  await signed(app, String(Math.floor(Date.now() / 1000) - 360)).expect(401);
  assert.deepEqual(calls, []);

  const response = await signed(app).expect(200);
  assert.deepEqual(calls, ['pronunciation', 'notifications']);
  assert.deepEqual(response.body.data, {
    pronunciation: { enabled: true, stats: { batchSize: 1 } },
    notifications: { enabled: true, stats: { batchSize: 5 } },
  });
});

test('scheduler coalesces overlapping requests and a failed job does not suppress the other', async () => {
  const app = express();
  let calls = 0;
  let start;
  let release;
  const started = new Promise((resolve) => { start = resolve; });
  const held = new Promise((resolve) => { release = resolve; });
  app.use(stagingJobsPath, createStagingJobsRouter({
    config,
    runPronunciation: async () => { start(); await held; throw new Error('test'); },
    runNotifications: async () => ({ calls: ++calls }),
  }));
  const first = signed(app).expect(503).then(({ body }) => body);
  await started;
  try {
    await signed(app).expect(202);
  } finally {
    release();
  }
  assert.deepEqual((await first).data, {
    pronunciation: { enabled: true, failed: true },
    notifications: { enabled: true, stats: { calls: 1 } },
  });
  await signed(app).expect(503);
  assert.equal(calls, 2);
});
