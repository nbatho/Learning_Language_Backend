import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import express from 'express';
import { z } from 'zod';
import YAML from 'yaml';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { buildPoolOptions } from '../src/database/pool.js';
import { authenticate, authorize } from '../src/middlewares/authenticate.js';
import { validate } from '../src/middlewares/validate.js';
import { errorHandler } from '../src/middlewares/error-handler.js';
import { requestContext } from '../src/middlewares/request-context.js';

const config = parseEnv({ NODE_ENV: 'test', CORS_ORIGINS: 'http://localhost:5173' });
const makeApp = (checkDatabase = async () => {}) => createApp({ config, healthRepository: { checkDatabase } });

test('liveness does not touch the DB; readiness does', async () => {
  let calls = 0;
  const app = makeApp(async () => { calls++; });
  const live = await request(app).get('/health').expect(200);
  assert.equal(calls, 0);
  assert.equal(live.body.data.status, 'ok');
  assert.equal(live.headers['x-request-id'], live.body.requestId);
  assert.equal(live.headers['x-powered-by'], undefined);
  const ready = await request(app).get('/health/ready').expect(200);
  assert.equal(ready.body.data.database, 'up');
  assert.equal(calls, 1);
});

test('readiness fails without leaking database errors', async () => {
  const res = await request(makeApp(async () => { throw new Error('password=secret'); })).get('/health/ready').expect(503);
  assert.equal(res.body.error.code, 'DATABASE_UNAVAILABLE');
  assert.ok(!JSON.stringify(res.body).includes('secret'));
});

test('Swagger UI and OpenAPI specification are served by the backend', async () => {
  const app = makeApp();
  const page = await request(app).get('/api-docs/').expect(200);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.match(page.text, /swagger-ui-init\.js/);
  const initializer = await request(app).get('/api-docs/swagger-ui-init.js').expect(200);
  assert.match(initializer.text, /\/openapi\.yaml/);
  await request(app).get('/api-docs/swagger-ui-bundle.js').expect(200);
  await request(app).get('/api-docs/swagger-ui.css').expect(200);
  const specification = await request(app).get('/openapi.yaml').expect(200);
  assert.match(specification.headers['content-type'], /yaml/);
  const document = YAML.parse(specification.text);
  assert.equal(document.openapi, '3.1.0');
  assert.equal(document.paths['/api/v2/auth/login'].post.operationId, 'auth_login');
});

test('business routes validate input and fail closed until services and auth are configured', async () => {
  const app = makeApp();
  const missingToken = await request(app).get('/api/v2/courses').expect(401);
  assert.equal(missingToken.body.error.code, 'UNAUTHENTICATED');
  const unconfigured = await request(app).get('/api/v2/courses').set('Authorization', 'Bearer token').expect(503);
  assert.equal(unconfigured.body.error.code, 'AUTH_NOT_CONFIGURED');
  const badPublicInput = await request(app).post('/api/v2/auth/login').send({ email: 'invalid', password: '' }).expect(422);
  assert.equal(badPublicInput.body.error.code, 'VALIDATION_ERROR');
  const scaffold = await request(app).post('/api/v2/auth/login').send({ email: 'learner@example.com', password: 'password123' }).expect(501);
  assert.equal(scaffold.body.error.code, 'NOT_IMPLEMENTED');
  await request(app).get('/api/v2/unknown-route').expect(404);
});

test('verified routes enforce roles before reaching unfinished services', async () => {
  const app = createApp({ config, verifyAccessToken: async () => ({ id: 'learner-id', roles: ['learner'] }) });
  const learner = await request(app).get('/api/v2/courses').set('Authorization', 'Bearer valid').expect(501);
  assert.equal(learner.body.error.code, 'NOT_IMPLEMENTED');
  await request(app).get('/api/v2/courses?limit=10&languageCode=zh').set('Authorization', 'Bearer valid').expect(501);
  await request(app).get('/api/v2/courses?limit=invalid').set('Authorization', 'Bearer valid').expect(422);
  const forbidden = await request(app).post('/api/v2/lessons/550e8400-e29b-41d4-a716-446655440000/publish')
    .set('Authorization', 'Bearer valid').send({ expectedVersion: 1 }).expect(403);
  assert.equal(forbidden.body.error.code, 'FORBIDDEN');
});

test('malformed JSON and large payloads produce safe errors', async () => {
  const app = makeApp();
  const malformed = await request(app).post('/api/v2/auth').set('Content-Type', 'application/json').send('{').expect(400);
  assert.equal(malformed.body.error.code, 'INVALID_JSON');
  const large = await request(app).post('/api/v2/auth').send({ text: 'a'.repeat(1024 * 1024) }).expect(413);
  assert.equal(large.body.error.code, 'PAYLOAD_TOO_LARGE');
});

test('CORS permits configured browser origins and native clients', async () => {
  const app = makeApp();
  await request(app).get('/health').expect(200);
  const res = await request(app).get('/health').set('Origin', 'http://localhost:5173').expect(200);
  assert.equal(res.headers['access-control-allow-origin'], 'http://localhost:5173');
  await request(app).get('/health').set('Origin', 'https://untrusted.example').expect(403);
});

test('API rate limiting leaves liveness available', async () => {
  const app = createApp({ config: { ...config, RATE_LIMIT_MAX: 1 }, healthRepository: { checkDatabase: async () => {} } });
  await request(app).get('/api/v2/courses').expect(401);
  const res = await request(app).get('/api/v2/courses').expect(429);
  assert.equal(res.body.error.code, 'RATE_LIMITED');
  await request(app).get('/health').expect(200);
});

function protectedApp(verifier) {
  const app = express();
  app.use(requestContext);
  app.get('/private', authenticate(verifier), authorize('admin'), (req, res) => res.json({ id: req.user.id }));
  app.use(errorHandler);
  return app;
}

test('authentication fails closed when missing or unconfigured', async () => {
  const app = protectedApp();
  await request(app).get('/private').expect(401);
  const res = await request(app).get('/private').set('Authorization', 'Bearer any-token').expect(503);
  assert.equal(res.body.error.code, 'AUTH_NOT_CONFIGURED');
});

test('verified identity is required and roles are enforced', async () => {
  await request(protectedApp(async () => null)).get('/private').set('Authorization', 'Bearer invalid').expect(401);
  await request(protectedApp(async () => ({ id: 'learner', roles: ['learner'] }))).get('/private').set('Authorization', 'Bearer valid').expect(403);
  const res = await request(protectedApp(async (token) => {
    assert.equal(token, 'verified-token');
    return { id: 'admin-id', roles: ['admin'] };
  })).get('/private').set('Authorization', 'Bearer verified-token').expect(200);
  assert.equal(res.body.id, 'admin-id');
});

test('validation uses parsed data and rejects invalid input', async () => {
  const app = express();
  app.use(requestContext);
  app.get('/items', validate(z.object({ query: z.object({ limit: z.coerce.number().int().min(1).max(100) }) })),
    (req, res) => res.json(req.validated.query));
  app.use(errorHandler);
  const res = await request(app).get('/items?limit=20').expect(200);
  assert.equal(res.body.limit, 20);
  await request(app).get('/items?limit=-1').expect(422);
});

test('invalid environment reports names without exposing values', () => {
  assert.throws(() => parseEnv({ DATABASE_URL: 'secret' }), (error) => error.message.includes('DATABASE_URL') && !error.message.includes('secret'));
});

test('database accepts separate Supabase connection fields without altering the password', () => {
  const variables = {
    DB_HOST: 'aws-0-example.pooler.supabase.com', DB_PORT: '5432', DB_NAME: 'postgres',
    DB_USER: 'postgres.example', DB_PASSWORD: 'a@b#c?d', DB_SSL: 'true',
  };
  const options = buildPoolOptions(parseEnv(variables));
  assert.equal(options.host, variables.DB_HOST);
  assert.equal(options.port, 5432);
  assert.equal(options.database, 'postgres');
  assert.equal(options.user, variables.DB_USER);
  assert.equal(options.password, variables.DB_PASSWORD);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(options.connectionString, undefined);
  assert.throws(() => parseEnv({ ...variables, DATABASE_URL: 'postgresql://example' }), /DATABASE_URL or DB_HOST/);
  assert.throws(() => parseEnv({ DB_HOST: variables.DB_HOST }), /DB_PORT/);
  assert.throws(() => parseEnv({ ...variables, DB_PORT: '65536' }), /DB_PORT/);
});
