import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createFeatureAiClient } from '../src/integrations/ai-client.js';
import { unavailable } from '../src/shared/errors/app-error.js';
import { parseRubricGradingResponse } from '../src/modules/assessments/assessment-grader.js';
import { gradeAttemptWithAi } from '../src/modules/assessments/assessments.service.js';
import { applyMigrations, readMigrations } from '../scripts/lib/migrations.js';

let db;
let pool;
let fixture;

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

  const add = async (table, values) => {
    const keys = Object.keys(values);
    const {
      rows: [row],
    } = await db.query(
      `INSERT INTO learning.${table} (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`,
      Object.values(values),
    );
    return row;
  };

  const learner = await add('learning_users', { display_name: 'Learner', explanation_locale: 'vi' });
  const admin = await add('learning_users', { display_name: 'Admin' });
  const reviewer = await add('learning_users', { display_name: 'Reviewer' });
  const otherReviewer = await add('learning_users', { display_name: 'Other Reviewer' });
  await add('learning_user_roles', { user_id: learner.id, role: 'learner' });
  await add('learning_user_roles', { user_id: admin.id, role: 'content_admin' });
  await add('learning_user_roles', { user_id: reviewer.id, role: 'reviewer' });
  await add('learning_user_roles', { user_id: otherReviewer.id, role: 'reviewer' });

  const hash = 'e'.repeat(64);
  const contentImport = await add('learning_content_imports', {
    manifest_key: 'ai-grading-test',
    manifest_hash: hash,
    source_references: '[]',
    authored_by: admin.id,
    reviewed_by: reviewer.id,
    reviewed_at: new Date(),
    status: 'approved',
  });
  const curriculum = await add('learning_curriculum_versions', {
    language_code: 'en',
    framework_code: 'ielts_academic',
    edition: 'ai-test',
    source_url: 'https://example.invalid/ai-test',
    retrieved_on: '2026-10-01',
    source_hash: hash,
  });
  const course = await add('learning_courses', {
    curriculum_id: curriculum.id,
    language_code: 'en',
    slug: 'ai-test-en',
    title: 'IELTS Core',
    target_band: 6.5,
    status: 'published',
    import_id: contentImport.id,
  });
  await add('learning_enrollments', { user_id: learner.id, course_id: course.id });
  const unit = await add('learning_units', { course_id: course.id, title: 'Unit 1', position: 1 });
  const bank = await add('learning_lessons', {
    unit_id: unit.id,
    course_id: course.id,
    language_code: 'en',
    stable_key: 'ai-bank',
    revision: 1,
    title: 'Assessment Bank',
    skill: 'reading',
    purpose: 'assessment_bank',
    position: 1,
    estimated_minutes: 20,
    import_id: contentImport.id,
    status: 'draft',
  });

  const makeRubric = async (key, skill) => {
    const criteria = [
      { id: randomUUID(), title: 'Hoàn thành yêu cầu', description: 'Trả lời đủ ý', levels: ['0', '1', '2', '3', '4', '5'] },
      { id: randomUUID(), title: 'Mạch lạc', description: 'Liên kết rõ ràng', levels: ['0', '1', '2', '3', '4', '5'] },
      { id: randomUUID(), title: 'Từ vựng', description: 'Đúng ngữ cảnh', levels: ['0', '1', '2', '3', '4', '5'] },
      { id: randomUUID(), title: 'Ngữ pháp', description: 'Ít lỗi cấu trúc', levels: ['0', '1', '2', '3', '4', '5'] },
    ];
    const row = await add('learning_rubrics', {
      skill,
      stable_key: key,
      version: 1,
      criteria: JSON.stringify(criteria),
      import_id: contentImport.id,
    });
    return { row, criteria };
  };

  const writingRubric = await makeRubric('ai-writing-rubric', 'writing');
  const speakingRubric = await makeRubric('ai-speaking-rubric', 'speaking');

  const listeningEx = await add('learning_exercises', {
    lesson_id: bank.id,
    course_id: course.id,
    language_code: 'en',
    type: 'multiple_choice',
    skill: 'listening',
    difficulty: 'basic',
    prompt: 'Listening Q1',
    options: JSON.stringify([{ id: 'a', text: 'Yes' }, { id: 'b', text: 'No' }]),
    estimated_minutes: 1,
    position: 1,
  });
  await add('learning_exercise_keys', {
    exercise_id: listeningEx.id,
    grading: JSON.stringify({ answer: 'a' }),
    explanation: 'Listening explanation',
  });

  const readingEx = await add('learning_exercises', {
    lesson_id: bank.id,
    course_id: course.id,
    language_code: 'en',
    type: 'multiple_choice',
    skill: 'reading',
    difficulty: 'basic',
    prompt: 'Reading Q1',
    options: JSON.stringify([{ id: 'a', text: 'Right' }, { id: 'b', text: 'Wrong' }]),
    estimated_minutes: 1,
    position: 2,
  });
  await add('learning_exercise_keys', {
    exercise_id: readingEx.id,
    grading: JSON.stringify({ answer: 'a' }),
    explanation: 'Reading explanation',
  });

  const writingEx = await add('learning_exercises', {
    lesson_id: bank.id,
    course_id: course.id,
    language_code: 'en',
    type: 'writing',
    skill: 'writing',
    difficulty: 'intermediate',
    prompt: 'Write 50 words about your study routine.',
    estimated_minutes: 10,
    position: 3,
  });

  const speakingEx = await add('learning_exercises', {
    lesson_id: bank.id,
    course_id: course.id,
    language_code: 'en',
    type: 'speaking',
    skill: 'speaking',
    difficulty: 'intermediate',
    prompt: 'Describe your favourite study place.',
    estimated_minutes: 5,
    position: 4,
  });

  await db.query(`UPDATE learning.learning_lessons SET status = 'published', published_at = now() WHERE id = $1`, [
    bank.id,
  ]);

  const assessment = await add('learning_assessments', {
    course_id: course.id,
    unit_id: unit.id,
    stable_key: 'ai-final-1',
    revision: 1,
    kind: 'module_final',
    title: 'Module 1 Final',
    duration_minutes: 40,
    pass_total: 60,
    pass_each_skill: 50,
    blueprint_key: 'final',
    blueprint_version: 1,
    blueprint: '{}',
    import_id: contentImport.id,
    status: 'draft',
  });

  const sections = {};
  for (const [position, skill, rubricId, exercise] of [
    [1, 'listening', null, listeningEx],
    [2, 'reading', null, readingEx],
    [3, 'writing', writingRubric.row.id, writingEx],
    [4, 'speaking', speakingRubric.row.id, speakingEx],
  ]) {
    const section = await add('learning_assessment_sections', {
      assessment_id: assessment.id,
      course_id: course.id,
      skill,
      rubric_id: rubricId,
      duration_minutes: 10,
      position,
    });
    const item = await add('learning_assessment_items', {
      section_id: section.id,
      assessment_id: assessment.id,
      course_id: course.id,
      exercise_id: exercise.id,
      points: 10,
      position: 1,
    });
    sections[skill] = { section, item };
  }

  await db.query(`UPDATE learning.learning_assessments SET status = 'published', published_at = now() WHERE id = $1`, [
    assessment.id,
  ]);

  const makeAssignment = async (key) =>
    add('learning_assessment_assignments', {
      assessment_id: assessment.id,
      user_id: learner.id,
      course_id: course.id,
      occurrence_key: key,
      opens_at: new Date(Date.now() - 60_000),
      due_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

  const makeAudioMedia = async (key) =>
    add('learning_media_objects', {
      owner_id: learner.id,
      purpose: 'assessment',
      storage_key: key,
      content_type: 'audio/wav',
      size_bytes: 1024,
      duration_ms: 4000,
      status: 'ready',
      consented_at: new Date(),
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

  fixture = {
    learner: { id: learner.id, roles: ['learner'] },
    admin: { id: admin.id, roles: ['content_admin'] },
    reviewer: { id: reviewer.id, roles: ['reviewer'] },
    otherReviewer: { id: otherReviewer.id, roles: ['reviewer'] },
    sections,
    writingRubric,
    speakingRubric,
    makeAssignment,
    makeAudioMedia,
  };
});

after(async () => {
  await db?.close();
});

test('parseRubricGradingResponse validates 4 criteria, clamps 0-5 and computes exact score', () => {
  const parsed = parseRubricGradingResponse('```json\n{"criteria":[4,5,3,4],"feedback":"  Tốt lắm!  "}\n```');
  assert.deepEqual(parsed, { criteria: [4, 5, 3, 4], score: 80, feedback: 'Tốt lắm!' });
  assert.throws(() => parseRubricGradingResponse('not json'), { status: 503 });
  assert.throws(() => parseRubricGradingResponse('{"criteria":[4,4,4],"feedback":"short"}'), { status: 503 });
});

test('AI rubric grading grades writing and speaking, returns criteria/feedback, and supports reviewer appeal override', async () => {
  const wavBytes = Buffer.from('RIFF....WAVEfmt test-audio-bytes');
  const aiCalls = [];
  const fakeAiClient = {
    isConfigured: () => true,
    async generateReply({ systemPrompt, messages, responseMimeType }) {
      aiCalls.push({ systemPrompt, messages, responseMimeType });
      const parts = messages[0].parts;
      const isSpeaking = parts.some((p) => p.inlineData);
      if (isSpeaking) {
        return {
          text: JSON.stringify({
            criteria: [3, 4, 4, 4],
            feedback: 'Phát âm rõ ràng, cần mở rộng thêm ví dụ.',
          }),
          model: 'gemini-3.1-flash-lite',
          latencyMs: 320,
        };
      }
      return {
        text: JSON.stringify({
          criteria: [4, 4, 3, 5],
          feedback: 'Bài viết đúng yêu cầu và cấu trúc mạch lạc.',
        }),
        model: 'gemini-3.1-flash-lite',
        latencyMs: 280,
      };
    },
  };
  const fakeStorage = {
    requireConfigured() {},
    async download(key) {
      assert.equal(key, 'assessment/speaking-1.wav');
      return wavBytes;
    },
    async createDownloadUrl(key) {
      return { url: `https://storage.example/signed/${encodeURIComponent(key)}?token=abc` };
    },
  };

  // Disable automatic background launch during submit so we can assert pending state first, then await gradeAttemptWithAi deterministically.
  const config = parseEnv({ NODE_ENV: 'test', ASSESSMENT_AI_GRADING: 'off', RATE_LIMIT_MAX: 1000 });
  const app = createApp({
    config,
    pool,
    storage: fakeStorage,
    aiClient: fakeAiClient,
    verifyAccessToken: async (token) =>
      ({ learner: fixture.learner, admin: fixture.admin, reviewer: fixture.reviewer, other: fixture.otherReviewer })[
        token
      ] ?? null,
  });
  const as = (role) => (req) => req.set('Authorization', `Bearer ${role}`);

  const assignment = await fixture.makeAssignment('ai-full-flow');
  const audioMedia = await fixture.makeAudioMedia('assessment/speaking-1.wav');

  const started = await as('learner')(
    request(app).post(`/api/v2/assessments/assignments/${assignment.id}/attempts`),
  )
    .send({ clientRequestId: 'start-ai-1' })
    .expect(200);
  const attemptId = started.body.data.id;

  // Answer all 4 skills.
  await as('learner')(
    request(app).put(`/api/v2/assessments/attempts/${attemptId}/responses/${fixture.sections.listening.item.id}`),
  )
    .send({ value: 'a', expectedVersion: 0, clientRequestId: 'ans-l' })
    .expect(200);
  await as('learner')(
    request(app).put(`/api/v2/assessments/attempts/${attemptId}/responses/${fixture.sections.reading.item.id}`),
  )
    .send({ value: 'a', expectedVersion: 0, clientRequestId: 'ans-r' })
    .expect(200);
  await as('learner')(
    request(app).put(`/api/v2/assessments/attempts/${attemptId}/responses/${fixture.sections.writing.item.id}`),
  )
    .send({
      value: 'I study English every evening at the library with my classmates for one hour.',
      expectedVersion: 0,
      clientRequestId: 'ans-w',
    })
    .expect(200);
  await as('learner')(
    request(app).put(`/api/v2/assessments/attempts/${attemptId}/responses/${fixture.sections.speaking.item.id}`),
  )
    .send({ mediaId: audioMedia.id, expectedVersion: 0, clientRequestId: 'ans-s' })
    .expect(200);

  // Submit: objective sections graded, writing & speaking queued for AI grading, scores hidden for learner.
  const submitted = await as('learner')(request(app).post(`/api/v2/assessments/attempts/${attemptId}/submit`))
    .send({ clientRequestId: 'submit-ai-1' })
    .expect(200);
  assert.equal(submitted.body.data.status, 'pending_review');

  const pendingResult = await as('learner')(request(app).get(`/api/v2/assessments/attempts/${attemptId}/result`)).expect(
    200,
  );
  assert.equal(pendingResult.body.data.scoresHidden, true);
  assert.equal(pendingResult.body.data.totalScore, null);

  // Run AI grading deterministically.
  const summary = await gradeAttemptWithAi({ attemptId, aiClient: fakeAiClient, storage: fakeStorage, pool });
  assert.deepEqual(summary, { graded: 2, failed: 0 });
  assert.equal(aiCalls.length, 2);
  assert.ok(aiCalls.every((c) => c.responseMimeType === 'application/json'));
  const speakingCall = aiCalls.find((c) => c.messages[0].parts.some((p) => p.inlineData));
  assert.equal(speakingCall.messages[0].parts[1].inlineData.mimeType, 'audio/wav');
  assert.equal(speakingCall.messages[0].parts[1].inlineData.data, wavBytes.toString('base64'));

  // Learner now sees final score (avg of 100, 100, 80, 75 = 88.75), passed=true, rubric breakdown and AI feedback.
  const gradedResult = await as('learner')(request(app).get(`/api/v2/assessments/attempts/${attemptId}/result`)).expect(
    200,
  );
  assert.equal(gradedResult.body.data.status, 'graded');
  assert.equal(gradedResult.body.data.scoresHidden, false);
  assert.equal(gradedResult.body.data.totalScore, 88.75);
  assert.equal(gradedResult.body.data.passed, true);
  const writingSec = gradedResult.body.data.sections.find((s) => s.skill === 'writing');
  const speakingSec = gradedResult.body.data.sections.find((s) => s.skill === 'speaking');
  assert.equal(writingSec.score, 80);
  assert.equal(writingSec.gradedBy, 'ai');
  assert.equal(writingSec.feedback, 'Bài viết đúng yêu cầu và cấu trúc mạch lạc.');
  assert.equal(writingSec.criteriaScores.length, 4);
  assert.deepEqual(
    writingSec.criteriaScores.map((c) => c.score),
    [4, 4, 3, 5],
  );
  assert.equal(speakingSec.score, 75);
  assert.equal(speakingSec.gradedBy, 'ai');
  assert.equal(speakingSec.feedback, 'Phát âm rõ ràng, cần mở rộng thêm ví dụ.');

  // Learner appeals; admin assigns human reviewer to both writing & speaking; reviewer reads package via GET /review.
  await as('learner')(request(app).post(`/api/v2/assessments/attempts/${attemptId}/review-requests`))
    .send({ reason: 'Xin xem lại điểm phần Viết.' })
    .expect(200);
  await as('admin')(request(app).post(`/api/v2/assessments/attempts/${attemptId}/reviewer`))
    .send({ reviewerId: fixture.reviewer.id, sectionId: fixture.sections.writing.section.id })
    .expect(200);
  await as('admin')(request(app).post(`/api/v2/assessments/attempts/${attemptId}/reviewer`))
    .send({ reviewerId: fixture.reviewer.id, sectionId: fixture.sections.speaking.section.id })
    .expect(200);

  // Unassigned reviewer gets 404; learner gets 403.
  await as('other')(request(app).get(`/api/v2/assessments/attempts/${attemptId}/review`)).expect(404);
  await as('learner')(request(app).get(`/api/v2/assessments/attempts/${attemptId}/review`)).expect(403);

  // Assigned reviewer reads written essay + signed speaking audio URL + current AI version/score/feedback.
  const reviewPkg = await as('reviewer')(request(app).get(`/api/v2/assessments/attempts/${attemptId}/review`)).expect(
    200,
  );
  assert.equal(reviewPkg.body.data.sections.length, 2);
  const revWriting = reviewPkg.body.data.sections.find((s) => s.skill === 'writing');
  const revSpeaking = reviewPkg.body.data.sections.find((s) => s.skill === 'speaking');
  assert.equal(revWriting.currentVersion, 1);
  assert.equal(revWriting.currentScore, 80);
  assert.match(revWriting.items[0].answerText, /study English every evening/);
  assert.equal(revSpeaking.currentVersion, 1);
  assert.equal(
    revSpeaking.items[0].audioUrl,
    'https://storage.example/signed/assessment%2Fspeaking-1.wav?token=abc',
  );

  // Human reviewer rescores writing to version 2 (all 5s = 100) with custom feedback.
  const rescored = await as('reviewer')(request(app).post(`/api/v2/assessments/attempts/${attemptId}/rubric`))
    .send({
      sectionId: fixture.sections.writing.section.id,
      criteria: fixture.writingRubric.criteria.map((c) => ({ criterionId: c.id, score: 5 })),
      feedback: 'Giáo viên chấm lại: diễn đạt rất tốt.',
      expectedVersion: 1,
      changeReason: 'Chấm lại sau phúc khảo',
    })
    .expect(200);
  assert.equal(rescored.body.data.totalScore, 93.75);
  const updatedWriting = rescored.body.data.sections.find((s) => s.skill === 'writing');
  assert.equal(updatedWriting.score, 100);
  assert.equal(updatedWriting.gradedBy, 'reviewer');
  assert.equal(updatedWriting.feedback, 'Giáo viên chấm lại: diễn đạt rất tốt.');
});

test('AI grading failure leaves section pending without writing fake scores', async () => {
  const failingAi = {
    isConfigured: () => true,
    async generateReply() {
      throw unavailable('AI service is temporarily unavailable.');
    },
  };
  const config = parseEnv({ NODE_ENV: 'test', ASSESSMENT_AI_GRADING: 'off', RATE_LIMIT_MAX: 1000 });
  const app = createApp({
    config,
    pool,
    aiClient: failingAi,
    verifyAccessToken: async () => fixture.learner,
  });
  const asLearner = (req) => req.set('Authorization', 'Bearer learner');
  const assignment = await fixture.makeAssignment('ai-failure-flow');
  const started = await asLearner(
    request(app).post(`/api/v2/assessments/assignments/${assignment.id}/attempts`),
  )
    .send({ clientRequestId: 'start-ai-fail' })
    .expect(200);
  const attemptId = started.body.data.id;
  await asLearner(
    request(app).put(`/api/v2/assessments/attempts/${attemptId}/responses/${fixture.sections.writing.item.id}`),
  )
    .send({ value: 'My study routine essay.', expectedVersion: 0, clientRequestId: 'ans-w-fail' })
    .expect(200);
  await asLearner(request(app).post(`/api/v2/assessments/attempts/${attemptId}/submit`))
    .send({ clientRequestId: 'submit-ai-fail' })
    .expect(200);

  const summary = await gradeAttemptWithAi({ attemptId, aiClient: failingAi, pool });
  assert.deepEqual(summary, { graded: 0, failed: 1 });

  const result = await asLearner(request(app).get(`/api/v2/assessments/attempts/${attemptId}/result`)).expect(200);
  assert.equal(result.body.data.status, 'pending_review');
  assert.equal(result.body.data.totalScore, null);
});

test('assessment grading uses its own Gemini key and model when set, else the chatbot client', async () => {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: String(url), key: options.headers['x-goog-api-key'] });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }), { status: 200 });
  };
  const config = parseEnv({
    NODE_ENV: 'test',
    AI_PROVIDER: 'gemini',
    AI_API_KEY: 'chat-key',
    ASSESSMENT_AI_API_KEY: 'exam-key',
    ASSESSMENT_AI_MODEL: 'gemini-exam',
  });
  const exam = createFeatureAiClient(config, { apiKey: config.ASSESSMENT_AI_API_KEY, model: config.ASSESSMENT_AI_MODEL }, fetch);
  await exam.generateReply({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(calls.at(-1).key, 'exam-key');
  assert.match(calls.at(-1).url, /models\/gemini-exam:generateContent$/);
  // Without its own settings it reuses AI_API_KEY / AI_MODEL.
  const shared = createFeatureAiClient(config, { apiKey: '', model: '' }, fetch);
  await shared.generateReply({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(calls.at(-1).key, 'chat-key');
  assert.match(calls.at(-1).url, /models\/gemini-3\.1-flash-lite:generateContent$/);

  const chatClient = { isConfigured: () => true, generateReply: async () => ({ text: '{}' }) };
  const own = createApp({ config, pool, aiClient: chatClient });
  assert.notEqual(own.locals.assessmentAiClient, chatClient);
  assert.equal(own.locals.assessmentAiClient.isConfigured(), true);
  assert.equal(own.locals.aiClient, chatClient);
  const fallback = createApp({ config: parseEnv({ NODE_ENV: 'test' }), pool, aiClient: chatClient });
  assert.equal(fallback.locals.assessmentAiClient, chatClient);
});
