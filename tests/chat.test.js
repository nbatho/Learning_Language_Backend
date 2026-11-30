import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createAiClient, resolveGeminiUrl } from '../src/integrations/ai-client.js';
import { unavailable } from '../src/shared/errors/app-error.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

let db;
let pool;
let learnerA;
let learnerB;
let zhCourseId;
let enCourseId;

before(async () => {
  db = new PGlite();
  await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
  const seed = await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8');
  await db.exec(`BEGIN; ${seed} COMMIT;`);

  let pending = Promise.resolve();
  pool = {
    query: (...args) => db.query(...args),
    async connect() {
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const previous = pending;
      pending = previous.then(() => gate);
      await previous;
      return { query: (...args) => db.query(...args), release };
    },
  };

  const insertUser = async (name, explanationLocale = 'vi') =>
    (
      await db.query(
        'INSERT INTO learning.learning_users (display_name, explanation_locale) VALUES ($1, $2) RETURNING id',
        [name, explanationLocale],
      )
    ).rows[0].id;

  const authorId = await insertUser('Author');
  const reviewerId = await insertUser('Reviewer');
  learnerA = { id: await insertUser('Learner A', 'vi'), roles: ['learner'] };
  learnerB = { id: await insertUser('Learner B', 'en'), roles: ['learner'] };

  const hash = 'c'.repeat(64);
  const {
    rows: [content],
  } = await db.query(
    `INSERT INTO learning.learning_content_imports
       (manifest_key, manifest_hash, source_references, authored_by, reviewed_by, reviewed_at, status)
     VALUES ('chat-test', $1, '[]', $2, $3, now(), 'approved') RETURNING id`,
    [hash, authorId, reviewerId],
  );
  const createCourse = async (languageCode, slug, title, levelLabel, targetBand) => {
    const {
      rows: [curriculum],
    } = await db.query(
      `INSERT INTO learning.learning_curriculum_versions
         (language_code, framework_code, edition, source_url, retrieved_on, source_hash)
       VALUES ($1, $2, 'test', 'https://example.invalid/chat', '2026-10-01', $3) RETURNING id`,
      [languageCode, languageCode === 'zh' ? 'hsk' : 'ielts_academic', hash],
    );
    const {
      rows: [course],
    } = await db.query(
      `INSERT INTO learning.learning_courses
         (curriculum_id, language_code, slug, title, level_label, target_band, status, import_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'published', $7) RETURNING id`,
      [curriculum.id, languageCode, slug, title, levelLabel, targetBand, content.id],
    );
    return course.id;
  };

  zhCourseId = await createCourse('zh', 'chat-hsk-1', 'HSK 1 Foundation', 'HSK 1', null);
  enCourseId = await createCourse('en', 'chat-ielts-6', 'IELTS Writing Core', null, 6.5);
});

after(async () => {
  await db?.close();
});

function buildTestApp({ aiClient, dailyLimit = 100 } = {}) {
  const config = parseEnv({
    NODE_ENV: 'test',
    RATE_LIMIT_MAX: 1000,
    CHAT_RATE_LIMIT_MAX: 1000,
    CHAT_DAILY_MESSAGE_LIMIT: dailyLimit,
  });
  return createApp({
    config,
    pool,
    aiClient,
    verifyAccessToken: async (token) => {
      if (token === 'token-a') return learnerA;
      if (token === 'token-b') return learnerB;
      return null;
    },
  });
}

test('ai-client routes default Gemini Studio and optional Vertex AI Express Mode URLs', async () => {
  assert.equal(
    resolveGeminiUrl({ model: 'gemini-3.1-flash-lite', baseUrl: '' }).href,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
  );
  assert.equal(
    resolveGeminiUrl({ model: 'gemini-3.1-flash-lite', baseUrl: 'https://aiplatform.googleapis.com' }).href,
    'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-flash-lite:generateContent',
  );

  const config = parseEnv({
    NODE_ENV: 'test',
    AI_PROVIDER: 'gemini',
    AI_API_KEY: 'AQ.test-key',
    AI_MODEL: 'gemini-3.1-flash-lite',
  });
  let captured;
  const client = createAiClient(config, async (url, options) => {
    captured = { url: url.href, headers: options.headers, body: JSON.parse(options.body), redirect: options.redirect };
    return Response.json({
      modelVersion: 'gemini-3.1-flash-lite',
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            parts: [
              { thought: true, text: 'internal reasoning must be hidden' },
              { text: '你好 (nǐ hǎo) nghĩa là xin chào.' },
            ],
          },
        },
      ],
      usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 14 },
    });
  });

  const reply = await client.generateReply({
    systemPrompt: 'You are a tutor.',
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
      { role: 'user', content: '你好 là gì?' },
    ],
  });
  assert.equal(
    captured.url,
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent',
  );
  assert.equal(captured.headers['x-goog-api-key'], 'AQ.test-key');
  assert.equal(captured.redirect, 'error');
  assert.equal(captured.body.contents[1].role, 'model');
  assert.equal(reply.text, '你好 (nǐ hǎo) nghĩa là xin chào.');
  assert.equal(reply.model, 'gemini-3.1-flash-lite');
  assert.equal(reply.promptTokens, 25);
  assert.equal(reply.completionTokens, 14);
});

test('ai-client maps unconfigured, upstream errors, rate limits and safety blocks cleanly', async () => {
  const unconfigured = createAiClient(parseEnv({ NODE_ENV: 'test', AI_PROVIDER: 'none' }), () =>
    assert.fail('unconfigured client must not call fetch'),
  );
  await assert.rejects(unconfigured.generateReply({ messages: [{ role: 'user', content: 'Hi' }] }), {
    status: 503,
    message: 'AI chatbot is not configured.',
  });

  const config = parseEnv({ NODE_ENV: 'test', AI_PROVIDER: 'gemini', AI_API_KEY: 'AQ.test-key' });
  const busy = createAiClient(config, async () => new Response('quota exceeded', { status: 429 }));
  await assert.rejects(busy.generateReply({ messages: [{ role: 'user', content: 'Hi' }] }), {
    status: 429,
  });

  const authErr = createAiClient(config, async () => new Response('secret provider error', { status: 401 }));
  await assert.rejects(authErr.generateReply({ messages: [{ role: 'user', content: 'Hi' }] }), {
    status: 503,
    message: 'AI service is temporarily unavailable. Please try again.',
  });

  const blocked = createAiClient(config, async () => Response.json({ promptFeedback: { blockReason: 'SAFETY' } }));
  await assert.rejects(blocked.generateReply({ messages: [{ role: 'user', content: 'Hi' }] }), {
    status: 400,
  });

  assert.throws(() => parseEnv({ NODE_ENV: 'test', AI_PROVIDER: 'gemini', AI_API_KEY: '' }), /AI_API_KEY/);
  assert.throws(
    () => parseEnv({ NODE_ENV: 'test', AI_BASE_URL: 'http://aiplatform.googleapis.com' }),
    /HTTPS origin/,
  );
});

test('chat flow manages sessions, context history, idempotency, pagination, isolation and limits', async () => {
  const aiCalls = [];
  let failNextAi = false;
  const aiClient = {
    async generateReply({ systemPrompt, messages }) {
      aiCalls.push({ systemPrompt, messages });
      if (failNextAi) {
        failNextAi = false;
        throw unavailable('AI service is temporarily unavailable. Please try again.');
      }
      return {
        text: `Phản hồi #${aiCalls.length} cho: ${messages.at(-1).content}`,
        model: 'gemini-2.5-flash',
        promptTokens: 20,
        completionTokens: 15,
        latencyMs: 120,
      };
    },
  };
  const app = buildTestApp({ aiClient });
  const asA = (req) => req.set('Authorization', 'Bearer token-a');
  const asB = (req) => req.set('Authorization', 'Bearer token-b');

  // Unauthenticated access is rejected.
  await request(app).get('/api/v2/chat/sessions').expect(401);

  // Cross-language course reference is rejected.
  await asA(request(app).post('/api/v2/chat/sessions'))
    .send({ languageCode: 'zh', courseId: enCourseId })
    .expect(404);

  // Create session with published course context.
  const created = await asA(request(app).post('/api/v2/chat/sessions'))
    .send({ languageCode: 'zh', courseId: zhCourseId })
    .expect(201);
  assert.equal(created.headers['cache-control'], 'no-store');
  const sessionId = created.body.data.id;
  assert.equal(created.body.data.languageCode, 'zh');
  assert.equal(created.body.data.courseId, zhCourseId);
  assert.equal(created.body.data.messageCount, 0);

  // GET /current returns the same active session for zh.
  const current = await asA(request(app).get(`/api/v2/chat/current?languageCode=zh&courseId=${zhCourseId}`)).expect(
    200,
  );
  assert.equal(current.body.data.id, sessionId);

  // First message: verifies Chinese system prompt, course context, auto-title, and saved pair.
  const turn1 = await asA(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: '你好 có nghĩa là gì?', clientRequestId: 'req-turn-1' })
    .expect(201);
  assert.equal(turn1.body.data.userMessage.sequenceNo, 1);
  assert.equal(turn1.body.data.assistantMessage.sequenceNo, 2);
  assert.equal(turn1.body.data.assistantMessage.replyToMessageId, turn1.body.data.userMessage.id);
  assert.equal(turn1.body.data.session.messageCount, 2);
  assert.equal(turn1.body.data.session.title, '你好 có nghĩa là gì?');
  assert.match(aiCalls[0].systemPrompt, /Mandarin Chinese/);
  assert.match(aiCalls[0].systemPrompt, /HSK 1 Foundation/);
  assert.match(aiCalls[0].systemPrompt, /Vietnamese/);

  // Idempotent retry with same clientRequestId + content must not call AI again.
  const replay = await asA(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: '你好 có nghĩa là gì?', clientRequestId: 'req-turn-1' })
    .expect(201);
  assert.equal(aiCalls.length, 1);
  assert.equal(replay.body.data.userMessage.id, turn1.body.data.userMessage.id);
  assert.equal(replay.body.data.assistantMessage.id, turn1.body.data.assistantMessage.id);

  // Reusing clientRequestId with a different message fails with 409.
  await asA(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: 'Câu hỏi khác', clientRequestId: 'req-turn-1' })
    .expect(409);

  // Upstream AI failure returns 503 and does not leave orphaned user messages in DB.
  failNextAi = true;
  await asA(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: 'Tin nhắn lúc AI lỗi', clientRequestId: 'req-turn-fail' })
    .expect(503);
  const afterFail = await asA(request(app).get(`/api/v2/chat/sessions/${sessionId}/messages`)).expect(200);
  assert.equal(afterFail.body.data.items.length, 2);

  // Second turn includes prior conversation history in chronological order.
  const turn2 = await asA(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: 'Cho tôi ví dụ câu với 你好' })
    .expect(201);
  assert.equal(turn2.body.data.userMessage.sequenceNo, 3);
  assert.equal(turn2.body.data.assistantMessage.sequenceNo, 4);
  assert.deepEqual(
    aiCalls.at(-1).messages.map((m) => m.role),
    ['user', 'assistant', 'user'],
  );

  // Message pagination in ascending and descending order.
  const page1 = await asA(request(app).get(`/api/v2/chat/sessions/${sessionId}/messages?limit=2&order=asc`)).expect(
    200,
  );
  assert.deepEqual(
    page1.body.data.items.map((m) => m.sequenceNo),
    [1, 2],
  );
  assert.ok(page1.body.data.nextCursor);
  const page2 = await asA(
    request(app).get(`/api/v2/chat/sessions/${sessionId}/messages?limit=2&order=asc&cursor=${page1.body.data.nextCursor}`),
  ).expect(200);
  assert.deepEqual(
    page2.body.data.items.map((m) => m.sequenceNo),
    [3, 4],
  );
  assert.equal(page2.body.data.nextCursor, null);

  const descPage = await asA(request(app).get(`/api/v2/chat/sessions/${sessionId}/messages?limit=2&order=desc`)).expect(
    200,
  );
  assert.deepEqual(
    descPage.body.data.items.map((m) => m.sequenceNo),
    [4, 3],
  );

  // Isolation: learner B cannot read, message, update or delete learner A's session.
  await asB(request(app).get(`/api/v2/chat/sessions/${sessionId}/messages`)).expect(404);
  await asB(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: 'Sneaky' })
    .expect(404);
  await asB(request(app).patch(`/api/v2/chat/sessions/${sessionId}`))
    .send({ title: 'Hacked' })
    .expect(404);
  await asB(request(app).delete(`/api/v2/chat/sessions/${sessionId}`)).expect(404);

  // Archiving blocks new messages; unarchiving restores sending.
  const archived = await asA(request(app).patch(`/api/v2/chat/sessions/${sessionId}`))
    .send({ title: 'Ôn HSK 1', status: 'archived' })
    .expect(200);
  assert.equal(archived.body.data.title, 'Ôn HSK 1');
  assert.equal(archived.body.data.status, 'archived');
  await asA(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: 'Gửi vào phiên đã lưu trữ' })
    .expect(409);

  // Soft-delete hides the session from list and blocks future access.
  await asA(request(app).delete(`/api/v2/chat/sessions/${sessionId}`)).expect(200);
  await asA(request(app).get(`/api/v2/chat/sessions/${sessionId}/messages`)).expect(404);
  const listed = await asA(request(app).get('/api/v2/chat/sessions')).expect(200);
  assert.equal(listed.body.data.items.some((s) => s.id === sessionId), false);
});

test('chat enforces daily message quota per user', async () => {
  const aiClient = {
    async generateReply() {
      return { text: 'OK', model: 'gemini-2.5-flash', promptTokens: 5, completionTokens: 2, latencyMs: 10 };
    },
  };
  const app = buildTestApp({ aiClient, dailyLimit: 1 });
  const asB = (req) => req.set('Authorization', 'Bearer token-b');

  const session = await asB(request(app).get('/api/v2/chat/current?languageCode=en')).expect(200);
  const sessionId = session.body.data.id;
  await asB(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: 'Explain present perfect.' })
    .expect(201);
  await asB(request(app).post(`/api/v2/chat/sessions/${sessionId}/messages`))
    .send({ content: 'Second message exceeds daily limit.' })
    .expect(429);
});
