import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createPushSender, PushError } from '../src/integrations/push-sender.js';
import { runNotificationWorkerOnce } from '../src/jobs/notification-worker.js';
import * as notifications from '../src/modules/notifications/notifications.service.js';
import { dataSchemas } from '../src/routes/contracts.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

let db, pool, app, course;
const config = parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 5000 });
// Bearer token → identity; `nosession` is an access token without a session id.
const identities = {};

const call = (method, path, body, token = 'learner') => {
  const req = request(app)[method](`/api/v2/notifications${path}`).set('Authorization', `Bearer ${token}`);
  return body === undefined ? req : req.send(body);
};
const add = async (table, values) =>
  (
    await db.query(
      `INSERT INTO learning.${table} (${Object.keys(values).join(',')})
      VALUES (${Object.keys(values)
        .map((_, i) => `$${i + 1}`)
        .join(',')}) RETURNING *`,
      Object.values(values),
    )
  ).rows[0];
const schema = (name, value) => assert.ok(z.fromJSONSchema(dataSchemas[name]).safeParse(value).success, name);
const minutes = (n) => new Date(Date.now() + n * 60000);
const quietOff = { enabled: true, timezone: 'Asia/Ho_Chi_Minh', quietStart: '00:00', quietEnd: '00:00' };
const deviceBody = (overrides = {}) => ({
  installationId: randomUUID(),
  platform: 'android',
  pushToken: `fcm-${randomUUID()}`,
  ...overrides,
});
const deviceRow = async (id) =>
  (
    await db.query(
      'SELECT user_id AS "userId", token, enabled, revoked_at AS "revokedAt" FROM learning.learning_device_tokens WHERE id=$1',
      [id],
    )
  ).rows[0];
const eventRow = async (id) =>
  (await db.query('SELECT status, error_code AS "errorCode" FROM learning.learning_notification_events WHERE id=$1', [id]))
    .rows[0];
const deliveriesOf = async (eventId) =>
  (
    await db.query(
      `SELECT id, status, retry_count AS "retryCount", error_code AS "errorCode", gateway_message_id AS "messageId"
      FROM learning.learning_notification_deliveries WHERE event_id=$1 ORDER BY id`,
      [eventId],
    )
  ).rows;

// A learner with a session, an enrollment and an active plan; `name` becomes their bearer token.
async function learner(name) {
  const user = await add('learning_users', { display_name: name });
  const session = await add('learning_auth_sessions', {
    user_id: user.id,
    refresh_hash: randomUUID(),
    expires_at: minutes(60 * 24),
  });
  await add('learning_enrollments', { user_id: user.id, course_id: course.id });
  const plan = await add('learning_study_plans', {
    user_id: user.id,
    course_id: course.id,
    goal: '{}',
    target_date: '2099-12-31',
    assessment_cycle: 'none',
    status: 'active',
    confirmed_at: new Date(),
  });
  identities[name] = { id: user.id, roles: ['learner'], sessionId: session.id };
  return { id: user.id, sessionId: session.id, plan, name };
}

// A due study reminder of a new task (the planner creates these when it schedules the task).
async function dueReminder(owner, { dueInMinutes = 120, scheduledAt = minutes(-1), expiresAt } = {}) {
  const task = await add('learning_plan_tasks', {
    plan_id: owner.plan.id,
    user_id: owner.id,
    course_id: course.id,
    kind: 'review',
    scheduled_at: minutes(10),
    due_at: minutes(dueInMinutes),
    estimated_minutes: 5,
  });
  const event = await add('learning_notification_events', {
    user_id: owner.id,
    task_id: task.id,
    type: 'study_reminder',
    schedule_version: task.schedule_version,
    event_key: `${owner.id}/${task.id}/study_reminder/${task.schedule_version}`,
    scheduled_at: scheduledAt,
    expires_at: expiresAt ?? task.due_at,
    next_attempt_at: scheduledAt,
  });
  return { task, event };
}

async function withDevice(owner, overrides) {
  await call('put', '/preferences', quietOff, owner.name).expect(200);
  return (await call('post', '/devices', deviceBody(overrides), owner.name).expect(200)).body.data;
}

// Worker tests share one queue: leave nothing due from an earlier test.
async function resetQueue() {
  await db.query(`UPDATE learning.learning_notification_deliveries SET status='cancelled', claim_until=NULL
    WHERE status IN ('pending','processing')`);
  await db.query(`UPDATE learning.learning_notification_events SET status='cancelled', claim_until=NULL
    WHERE status IN ('pending','processing')`);
}

function fakeSender(outcome = () => ({ messageId: `projects/demo/messages/${randomUUID()}` })) {
  const sent = [];
  return {
    name: 'fake',
    configured: true,
    sent,
    async send(message) {
      sent.push(message);
      const result = outcome(message, sent.length);
      if (result instanceof Error) throw result;
      return result;
    },
  };
}
const tick = (sender) => runNotificationWorkerOnce({ pool, sender, batchSize: 50, leaseSeconds: 60 });

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  let pending = Promise.resolve();
  pool = {
    query: (...args) => db.query(...args),
    async connect() {
      let release;
      const next = new Promise((resolve) => {
        release = resolve;
      });
      const previous = pending;
      pending = previous.then(() => next);
      await previous;
      return { query: (...args) => db.query(...args), release };
    },
  };
  await add('learning_languages', {
    code: 'en',
    name: 'English',
    capabilities: JSON.stringify({ features: { planner: true } }),
  });
  const curriculum = await add('learning_curriculum_versions', {
    language_code: 'en',
    framework_code: 'supplementary',
    edition: 'test',
    source_url: 'https://example.invalid/notifications',
    retrieved_on: '2026-10-30',
    source_hash: 'c'.repeat(64),
  });
  course = await add('learning_courses', {
    curriculum_id: curriculum.id,
    language_code: 'en',
    slug: 'notifications',
    title: 'Notification tests',
    status: 'published',
    feature_flags: '{}',
  });
  await learner('learner');
  await learner('other');
  identities.nosession = { id: identities.learner.id, roles: ['learner'] };
  app = createApp({ config, pool, verifyAccessToken: async (token) => identities[token] });
});

test('preferences default, validate HH:mm and IANA zones, and bump version', async () => {
  const defaults = (await call('get', '/preferences').expect(200)).body.data;
  schema('NotificationPreferences', defaults);
  assert.deepEqual(defaults, {
    enabled: true,
    timezone: 'Asia/Ho_Chi_Minh',
    quietStart: '22:00',
    quietEnd: '07:00',
    reminderLeadMinutes: 15,
    version: 1,
  });
  const body = { enabled: false, timezone: 'Europe/London', quietStart: '23:30', quietEnd: '06:15' };
  const updated = (await call('put', '/preferences', body).expect(200)).body.data;
  assert.deepEqual(updated, { ...body, reminderLeadMinutes: 15, version: 2 }, 'an older app keeps the lead time');
  assert.deepEqual((await call('get', '/preferences').expect(200)).body.data, updated);
  const stored = (
    await db.query('SELECT notification_preferences AS p FROM learning.learning_users WHERE id=$1', [identities.learner.id])
  ).rows[0].p;
  assert.equal(stored.enabled, false, 'planner reads enabled=false and stops creating reminders');
  assert.deepEqual(stored.enabledTypes, ['study_reminder', 'due_reminder', 'overdue_reminder']);
  assert.equal(stored.quietStart, '23:30:00');

  const invalid = (await call('put', '/preferences', { ...body, timezone: '+07:00', quietStart: '24:00' }).expect(422))
    .body.error;
  assert.deepEqual(invalid.details.map(({ field }) => field), ['body.timezone', 'body.quietStart']);
  await call('put', '/preferences', { ...body, quietEnd: '7:00' }).expect(422);
  await call('put', '/preferences', { enabled: true }).expect(422);
  assert.equal((await call('get', '/preferences', undefined, 'other').expect(200)).body.data.version, 1);
  await request(app).get('/api/v2/notifications/preferences').expect(401);
});

test('devices register idempotently, move between accounts and are capped per account', async () => {
  const first = deviceBody();
  const receipt = (await call('post', '/devices', first).expect(200)).body.data;
  assert.deepEqual(Object.keys(receipt).sort(), ['id', 'status']);
  assert.equal(receipt.status, 'active');
  // Same installation, refreshed FCM token: same row, new token.
  const refreshed = (await call('post', '/devices', { ...first, pushToken: 'fcm-refreshed' }).expect(200)).body.data;
  assert.equal(refreshed.id, receipt.id);
  assert.equal((await deviceRow(receipt.id)).token, 'fcm-refreshed');
  assert.equal((await call('post', '/devices', { ...first, pushToken: 'fcm-refreshed' }).expect(200)).body.data.id, receipt.id);

  // Another account gets the same token (account switch on the phone): the old row is revoked.
  const moved = (await call('post', '/devices', deviceBody({ pushToken: 'fcm-refreshed' }), 'other').expect(200)).body
    .data;
  assert.notEqual(moved.id, receipt.id);
  const old = await deviceRow(receipt.id);
  assert.equal(old.enabled, false);
  assert.equal(old.token, null);
  assert.equal(old.userId, identities.learner.id, 'history keeps its owner');
  // Logging back in on that installation re-enables the learner's own row.
  assert.equal((await call('post', '/devices', { ...first, pushToken: 'fcm-back' }).expect(200)).body.data.id, receipt.id);
  assert.equal((await deviceRow(receipt.id)).enabled, true);

  // Another account on the same installation revokes the learner's registration.
  const shared = (await call('post', '/devices', { ...deviceBody(), installationId: first.installationId }, 'other').expect(200))
    .body.data;
  assert.equal((await deviceRow(receipt.id)).enabled, false);
  assert.equal((await deviceRow(shared.id)).enabled, true);

  await call('post', '/devices', deviceBody({ platform: 'ios' })).expect(422);
  await call('post', '/devices', deviceBody({ pushToken: '' })).expect(422);
  await call('post', '/devices', deviceBody(), 'nosession').expect(401);

  const capped = await learner('capped');
  const ids = [];
  for (let i = 0; i < 6; i += 1) {
    ids.push((await call('post', '/devices', deviceBody(), capped.name).expect(200)).body.data.id);
    await db.query("UPDATE learning.learning_device_tokens SET last_seen_at = now() - $2 * interval '1 minute' WHERE id=$1", [
      ids.at(-1),
      10 - i,
    ]);
  }
  const active = (
    await db.query('SELECT id FROM learning.learning_device_tokens WHERE user_id=$1 AND enabled', [capped.id])
  ).rows.map(({ id }) => id);
  assert.equal(active.length, 5);
  assert.ok(!active.includes(ids[0]), 'the least recently seen device is revoked');
});

test('devices are revoked by their owner, idempotently, and on logout', async () => {
  const owner = await learner('revoker');
  const device = (await call('post', '/devices', deviceBody(), owner.name).expect(200)).body.data;
  await call('delete', `/devices/${device.id}`, undefined, 'other').expect(404);
  await call('delete', `/devices/${randomUUID()}`, undefined, owner.name).expect(404);
  assert.deepEqual((await call('delete', `/devices/${device.id}`, undefined, owner.name).expect(200)).body.data, {
    success: true,
  });
  await call('delete', `/devices/${device.id}`, undefined, owner.name).expect(200);
  const row = await deviceRow(device.id);
  assert.equal(row.enabled, false);
  assert.equal(row.token, null);
  assert.ok(row.revokedAt);

  const kept = await learner('kept');
  const keptDevice = (await call('post', '/devices', deviceBody(), kept.name).expect(200)).body.data;
  const loggedOut = (await call('post', '/devices', deviceBody(), owner.name).expect(200)).body.data;
  await request(app).post('/api/v2/auth/logout').set('Authorization', `Bearer ${owner.name}`).expect(200);
  assert.equal((await deviceRow(loggedOut.id)).enabled, false);
  assert.equal((await deviceRow(keptDevice.id)).enabled, true);
});

test('history lists own events newest first with a cursor', async () => {
  const owner = await learner('historian');
  const created = [];
  for (const offset of [-30, -20, -10]) created.push((await dueReminder(owner, { scheduledAt: minutes(offset) })).event);
  await resetQueue();
  const first = (await call('get', '/events?limit=2', undefined, owner.name).expect(200)).body.data;
  schema('NotificationEvent', first.items[0]);
  assert.deepEqual(first.items.map(({ id }) => id), [created[2].id, created[1].id]);
  assert.equal(first.items[0].status, 'cancelled');
  assert.ok(first.nextCursor);
  const second = (await call('get', `/events?limit=2&cursor=${first.nextCursor}`, undefined, owner.name).expect(200)).body
    .data;
  assert.deepEqual(second.items.map(({ id }) => id), [created[0].id]);
  assert.equal(second.nextCursor, null);
  await call('get', `/events?cursor=${first.nextCursor}`, undefined, 'other').expect(422);
  await call('get', '/events?cursor=nope', undefined, owner.name).expect(422);
  assert.equal((await call('get', '/events', undefined, (await learner('quiet')).name).expect(200)).body.data.items.length, 0);
});

test('the worker sends a data-only push and completes the event', async () => {
  await resetQueue();
  const owner = await learner('sender');
  const device = await withDevice(owner, { pushToken: 'fcm-sender' });
  const { event, task } = await dueReminder(owner);
  const sender = fakeSender();
  const stats = await tick(sender);
  assert.equal(stats.dispatched, 1);
  assert.equal(stats.sent, 1);
  assert.equal(stats.finalized, 1);
  assert.equal(sender.sent.length, 1);
  const [message] = sender.sent;
  assert.equal(message.token, 'fcm-sender');
  assert.equal(message.collapseKey, event.event_key);
  assert.ok(message.ttlSeconds > 0 && message.ttlSeconds <= 120 * 60);
  assert.deepEqual(Object.keys(message.data).sort(), [
    'eventId',
    'eventKey',
    'expiresAt',
    'scheduledAt',
    'taskId',
    'type',
    'userId',
  ]);
  assert.equal(message.data.taskId, task.id);
  assert.equal(message.data.userId, owner.id);
  assert.deepEqual(await eventRow(event.id), { status: 'completed', errorCode: null });
  const [delivery] = await deliveriesOf(event.id);
  assert.equal(delivery.status, 'gateway_accepted');
  assert.match(delivery.messageId, /^projects\/demo\/messages\//);
  const history = (await call('get', '/events', undefined, owner.name).expect(200)).body.data.items;
  assert.deepEqual(history.map(({ status }) => status), ['completed']);
  // Nothing is sent twice.
  assert.equal((await tick(sender)).claimed, 0);
  assert.equal(sender.sent.length, 1);
  assert.equal((await deviceRow(device.id)).enabled, true);
});

test('dispatch skips disabled, quiet, over-limit and unreachable reminders and cancels stale ones', async () => {
  await resetQueue();
  const owner = await learner('picky');
  await withDevice(owner);
  const sender = fakeSender();

  await call('put', '/preferences', { ...quietOff, enabled: false }, owner.name).expect(200);
  const disabled = (await dueReminder(owner)).event;
  await tick(sender);
  assert.deepEqual(await eventRow(disabled.id), { status: 'skipped', errorCode: 'DISABLED' });

  // Quiet hours are checked at dispatch time, in the preferences time zone (window across midnight).
  await call('put', '/preferences', { ...quietOff, timezone: 'UTC', quietStart: '22:00', quietEnd: '07:00' }, owner.name)
    .expect(200);
  const quiet = (await dueReminder(owner)).event;
  await notifications.dispatchEvents({ limit: 50, now: () => new Date('2026-01-01T23:30:00Z'), pool });
  assert.deepEqual(await eventRow(quiet.id), { status: 'skipped', errorCode: 'QUIET_HOURS' });
  const awake = (await dueReminder(owner)).event;
  await notifications.dispatchEvents({ limit: 50, now: () => new Date('2026-01-01T07:00:00Z'), pool });
  assert.equal((await eventRow(awake.id)).status, 'processing');

  // At most 3 reminders per local day: `awake` was the first.
  await call('put', '/preferences', quietOff, owner.name).expect(200);
  const day = [];
  for (let i = 0; i < 3; i += 1) day.push((await dueReminder(owner, { scheduledAt: new Date(awake.scheduled_at) })).event);
  await tick(sender);
  const outcomes = (await Promise.all(day.map(({ id }) => eventRow(id)))).map(({ status, errorCode }) => `${status}:${errorCode}`);
  assert.deepEqual(outcomes.sort(), ['completed:null', 'completed:null', 'skipped:DAILY_LIMIT']);
  // Another local day of that time zone has its own count.
  const previousDay = (await dueReminder(owner, { scheduledAt: new Date(new Date(awake.scheduled_at).getTime() - 86400000) })).event;
  await tick(sender);
  assert.equal((await eventRow(previousDay.id)).status, 'completed');

  const stale = await dueReminder(owner, { scheduledAt: minutes(-60 * 24 * 2) });
  await db.query('UPDATE learning.learning_plan_tasks SET schedule_version = schedule_version + 1 WHERE id=$1', [
    stale.task.id,
  ]);
  await tick(sender);
  assert.deepEqual(await eventRow(stale.event.id), { status: 'cancelled', errorCode: 'STALE_SCHEDULE' });

  const lonely = await learner('lonely');
  await call('put', '/preferences', quietOff, lonely.name).expect(200);
  const noDevice = (await dueReminder(lonely)).event;
  // A device of a revoked session cannot receive pushes either.
  await call('post', '/devices', deviceBody(), lonely.name).expect(200);
  await db.query('UPDATE learning.learning_auth_sessions SET revoked_at = now() WHERE id=$1', [lonely.sessionId]);
  await tick(sender);
  assert.deepEqual(await eventRow(noDevice.id), { status: 'skipped', errorCode: 'NO_DEVICE' });

  const late = (await dueReminder(owner, { scheduledAt: minutes(-2), expiresAt: minutes(-1) })).event;
  await tick({ name: 'none', configured: false });
  assert.deepEqual(await eventRow(late.id), { status: 'skipped', errorCode: 'EXPIRED' });
});

test('an unconfigured sender only cleans up and leaves reminders pending', async () => {
  await resetQueue();
  const owner = await learner('waiting');
  await withDevice(owner);
  const { event } = await dueReminder(owner);
  const stats = await tick({ name: 'none', configured: false });
  assert.equal(stats.dispatched, 0);
  assert.equal(stats.claimed, 0);
  assert.deepEqual(await eventRow(event.id), { status: 'pending', errorCode: null });
});

test('a reschedule after dispatch cancels the unsent delivery and the event', async () => {
  await resetQueue();
  const owner = await learner('mover');
  await withDevice(owner);
  const { event, task } = await dueReminder(owner);
  await notifications.dispatchEvents({ limit: 50, pool });
  assert.equal((await eventRow(event.id)).status, 'processing');
  await db.query('UPDATE learning.learning_plan_tasks SET schedule_version = schedule_version + 1 WHERE id=$1', [task.id]);
  const sender = fakeSender();
  await tick(sender);
  assert.equal(sender.sent.length, 0);
  assert.deepEqual((await deliveriesOf(event.id)).map(({ status }) => status), ['cancelled']);
  assert.deepEqual(await eventRow(event.id), { status: 'cancelled', errorCode: 'DELIVERY_CANCELLED' });
});

test('transient push errors retry with backoff, then fail after the third retry', async () => {
  await resetQueue();
  const owner = await learner('flaky');
  await withDevice(owner);
  const { event } = await dueReminder(owner, { dueInMinutes: 24 * 60 });
  const sender = fakeSender(() => new PushError('PUSH_UNAVAILABLE', { retryable: true }));
  const delays = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await tick(sender);
    const [delivery] = await deliveriesOf(event.id);
    const { rows } = await db.query(
      `SELECT round(extract(epoch FROM next_attempt_at - clock_timestamp()))::integer AS wait
      FROM learning.learning_notification_deliveries WHERE id=$1`,
      [delivery.id],
    );
    delays.push(rows[0].wait);
    if (attempt < 3) {
      assert.deepEqual([delivery.status, delivery.retryCount, delivery.errorCode], ['pending', attempt + 1, 'PUSH_UNAVAILABLE']);
      assert.equal((await eventRow(event.id)).status, 'processing');
      await db.query('UPDATE learning.learning_notification_deliveries SET next_attempt_at = now() WHERE id=$1', [delivery.id]);
    } else {
      assert.deepEqual([delivery.status, delivery.retryCount], ['failed', 3]);
    }
  }
  assert.ok(Math.abs(delays[0] - 60) <= 2 && Math.abs(delays[1] - 300) <= 2 && Math.abs(delays[2] - 900) <= 2, String(delays));
  assert.equal(sender.sent.length, 4);
  assert.deepEqual(await eventRow(event.id), { status: 'failed', errorCode: 'DELIVERY_FAILED' });

  // No retry once the next attempt would land after the end of the task.
  const soon = (await dueReminder(owner, { expiresAt: new Date(Date.now() + 30000) })).event;
  await tick(sender);
  assert.equal((await deliveriesOf(soon.id))[0].status, 'failed');

  const rejected = (await dueReminder(owner, { scheduledAt: minutes(-60 * 24 * 3) })).event;
  await tick(fakeSender(() => new PushError('PUSH_REJECTED')));
  assert.deepEqual((await deliveriesOf(rejected.id)).map(({ status, errorCode }) => [status, errorCode]), [
    ['failed', 'PUSH_REJECTED'],
  ]);
});

test('an unregistered token fails the delivery and revokes the device', async () => {
  await resetQueue();
  const owner = await learner('gone');
  const device = await withDevice(owner);
  const { event } = await dueReminder(owner);
  await tick(fakeSender(() => new PushError('TOKEN_UNREGISTERED', { unregistered: true })));
  assert.deepEqual((await deliveriesOf(event.id)).map(({ status, errorCode }) => [status, errorCode]), [
    ['failed', 'TOKEN_UNREGISTERED'],
  ]);
  const row = await deviceRow(device.id);
  assert.equal(row.enabled, false);
  assert.equal(row.token, null);
  assert.deepEqual(await eventRow(event.id), { status: 'failed', errorCode: 'DELIVERY_FAILED' });
});

test('stale claims are recovered and a lost lease never overwrites the result', async () => {
  await resetQueue();
  const owner = await learner('crashed');
  await withDevice(owner);
  const { event } = await dueReminder(owner);
  await notifications.dispatchEvents({ limit: 50, pool });
  const [job] = (await notifications.claimDeliveries({ limit: 50, leaseSeconds: 60, pool })).claimed;
  assert.ok(job.token && job.lease);
  // The worker died: the lease runs out and another worker claims the delivery again.
  await db.query("UPDATE learning.learning_notification_deliveries SET claim_until = now() - interval '1 second' WHERE id=$1", [
    job.id,
  ]);
  const again = await notifications.claimDeliveries({ limit: 50, leaseSeconds: 60, pool });
  assert.equal(again.retried, 1);
  assert.equal(again.claimed.length, 1);
  assert.equal(again.claimed[0].retryCount, 1);
  const lost = await notifications.recordDeliveryResult({ input: { ...job, deliveryId: job.id, messageId: 'late' }, pool });
  assert.equal(lost, null);
  const owned = again.claimed[0];
  const accepted = await notifications.recordDeliveryResult({
    input: { ...owned, deliveryId: owned.id, messageId: 'projects/demo/messages/1' },
    pool,
  });
  assert.equal(accepted.status, 'gateway_accepted');
  await notifications.finalizeEvents({ pool });
  assert.equal((await eventRow(event.id)).status, 'completed');
});

test('the FCM sender posts a data-only HTTP v1 message and maps errors', async () => {
  const requests = [];
  let reply = { status: 200, body: { name: 'projects/demo-project/messages/0:1' } };
  const fetch = async (url, init) => {
    requests.push({ url, init });
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  };
  const fcm = createPushSender(
    { PUSH_PROVIDER: 'fcm', FCM_PROJECT_ID: 'demo-project' },
    { fetch, getAccessToken: async () => 'oauth-token' },
  );
  assert.equal(fcm.configured, true);
  const message = { token: 'device-token', collapseKey: 'u/t/study_reminder/1', ttlSeconds: 600.7, data: { eventKey: 'k', n: 1 } };
  assert.deepEqual(await fcm.send(message), { messageId: 'projects/demo-project/messages/0:1' });
  assert.equal(requests[0].url, 'https://fcm.googleapis.com/v1/projects/demo-project/messages:send');
  assert.equal(requests[0].init.headers.Authorization, 'Bearer oauth-token');
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    message: {
      token: 'device-token',
      data: { eventKey: 'k', n: '1' },
      android: { priority: 'HIGH', ttl: '600s', collapse_key: 'u/t/study_reminder/1' },
    },
  });

  const failure = async () => {
    try {
      await fcm.send(message);
    } catch (error) {
      assert.ok(error instanceof PushError);
      return { code: error.code, retryable: error.retryable, unregistered: error.unregistered };
    }
    assert.fail('expected a PushError');
  };
  const fcmError = (status, errorCode) => ({
    status,
    body: { error: { status: 'X', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }] } },
  });
  reply = fcmError(404, 'UNREGISTERED');
  assert.deepEqual(await failure(), { code: 'TOKEN_UNREGISTERED', retryable: false, unregistered: true });
  reply = fcmError(403, 'SENDER_ID_MISMATCH');
  assert.deepEqual(await failure(), { code: 'TOKEN_SENDER_MISMATCH', retryable: false, unregistered: true });
  reply = fcmError(400, 'INVALID_ARGUMENT');
  assert.deepEqual(await failure(), { code: 'PUSH_REJECTED', retryable: false, unregistered: false });
  reply = fcmError(503, 'UNAVAILABLE');
  assert.deepEqual(await failure(), { code: 'PUSH_UNAVAILABLE', retryable: true, unregistered: false });
  reply = { status: 401, body: { error: { status: 'UNAUTHENTICATED' } } };
  assert.deepEqual(await failure(), { code: 'PUSH_UNAVAILABLE', retryable: true, unregistered: false });
  reply = new TypeError('fetch failed');
  assert.deepEqual(await failure(), { code: 'PUSH_UNAVAILABLE', retryable: true, unregistered: false });

  assert.equal(createPushSender(parseEnv({ NODE_ENV: 'test' })).configured, false);
  assert.throws(() => parseEnv({ NODE_ENV: 'test', PUSH_PROVIDER: 'fcm', FCM_PROJECT_ID: 'demo' }), /PUSH_PROVIDER=fcm/);
});

test('migration 015 keeps one live owner per token and drops tokens of revoked devices', async () => {
  const owner = identities.other.id;
  const reject = async (sql, values, code) => {
    await assert.rejects(db.query(sql, values), (error) => error.code === code);
  };
  const insert = 'INSERT INTO learning.learning_device_tokens (user_id, installation_id, token, enabled, revoked_at) VALUES ($1,$2,$3,$4,$5)';
  await db.query(insert, [owner, randomUUID(), 'migration-token', true, null]);
  await reject(insert, [owner, randomUUID(), 'migration-token', true, null], '23505');
  await reject(insert, [owner, randomUUID(), 'kept-token', false, new Date()], '23514');
  await reject(insert, [owner, randomUUID(), null, true, null], '23514');
  await db.query(insert, [owner, randomUUID(), null, false, new Date()]);
  await db.query(insert, [owner, randomUUID(), null, false, new Date()]);
});
