import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createOcrClient } from '../src/integrations/ocr-client.js';

const config = parseEnv({ NODE_ENV: 'test', OCR_API_KEY: 'test-only-key', OCR_TIMEOUT_MS: '30000' });
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=';
const route = '/api/v2/vocabulary/ocr';

test('OCR endpoint authenticates, checks flags, validates the image and forwards through the configured Space', async () => {
  let enabled = true;
  let upstreamCalls = 0;
  const pool = {
    async query(sql, params) {
      assert.match(sql, /learning_languages/);
      assert.deepEqual(params, ['zh', null]);
      return { rows: [{ capabilities: { features: { vocabulary: true, ocr: enabled } }, featureFlags: null }] };
    },
  };
  const scanOcrImage = createOcrClient(config, async (url, options) => {
    upstreamCalls++;
    assert.equal(url.href, 'https://peguiinn-ocr-service.hf.space/scan');
    assert.equal(options.headers['x-ocr-api-key'], 'test-only-key');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { image: png });
    return Response.json({ text: '你好', regions: [{ text: '你好', confidence: 0.99 }] });
  });
  const app = createApp({ config, pool, scanOcrImage, verifyAccessToken: async () => ({ id: 'learner', roles: ['learner'] }) });
  const authenticated = (image) => request(app).post(route).set('Authorization', 'Bearer token').send({ languageCode: 'zh', image });

  await request(app).post(route).send({ languageCode: 'zh', image: png }).expect(401);
  await authenticated('not*base64').expect(400);
  enabled = false;
  await authenticated(png).expect(403);
  assert.equal(upstreamCalls, 0);
  enabled = true;

  const response = await authenticated(png).expect(200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.body.data, { text: '你好', regions: [{ text: '你好' }] });
  assert.equal(upstreamCalls, 1);
});

test('OCR hides errors from the upstream and maps an upstream auth failure to service unavailable', async () => {
  const scan = createOcrClient(config, async () => new Response('provider secret', { status: 401 }));
  await assert.rejects(scan(png), { status: 503, message: 'OCR is temporarily unavailable. Please try again.' });
  const missing = createOcrClient({ ...config, OCR_API_KEY: '' }, () => assert.fail('missing key must never call the Space'));
  await assert.rejects(missing(png), { status: 503, message: 'OCR is not configured.' });
});
