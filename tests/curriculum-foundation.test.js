import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createApp } from '../src/app.js';
import versions from '../src/shared/curriculum-audio-versions.json' with { type: 'json' };
import audioIndex from '../data/curriculum/foundation/audio-index.json' with { type: 'json' };
import { test } from 'node:test';
import request from 'supertest';
import { readFoundation } from '../scripts/lib/foundation-data.js';
import { importFoundationModule } from '../scripts/lib/foundation-import.js';
import { withTransaction } from '../src/database/transaction.js';
import { createPilotFixture } from './helpers/curriculum-pilot-fixture.js';

const data = async (req, status = 200) => (await req.expect(status)).body.data;
const client = (app, token) => (method, path, body) => {
  const req = request(app)[method](`/api/v2/${path}`).set('Authorization', `Bearer ${token}`);
  return body ? req.send(body) : req;
};
const login = async (app, email, password) =>
  (await data(request(app).post('/api/v2/auth/login').send({ email, password }))).accessToken;

const parseBytes = (stream, done) => {
  const chunks = [];
  stream.on('data', (chunk) => chunks.push(chunk));
  stream.on('end', () => done(null, Buffer.concat(chunks)));
  stream.on('error', done);
};

async function verifyAudio(app, url) {
  assert.match(url, /^\/media\/curriculum\/[a-f0-9]{64}\.wav$/);
  const response = await request(app).get(url).set('Range', 'bytes=0-43').buffer().parse(parseBytes).expect(206);
  assert.match(response.headers['content-type'], /^audio\//);
  assert.equal(response.body.subarray(0, 4).toString(), 'RIFF');
  assert.equal(response.body.subarray(8, 12).toString(), 'WAVE');
  assert.match(response.headers['content-range'], /^bytes 0-43\/\d+$/);
}

test('published curriculum audio URLs resolve to hash-verified WAVs with the new voices', async () => {
  const app = createApp();
  assert.deepEqual(Object.keys(versions).sort(), Object.values(audioIndex).map(({ file }) => file).sort());
  for (const [previous, current] of Object.entries(versions)) {
    assert.notEqual(previous, current);
    const oldUrl = '/media/curriculum/' + previous;
    const newUrl = '/media/curriculum/' + current;
    const redirect = await request(app).head(oldUrl + '?probe=1').expect(307);
    assert.equal(redirect.headers.location, newUrl + '?probe=1');
    assert.equal(redirect.headers['cache-control'], 'no-store');
    const audio = await request(app).get(newUrl).buffer().parse(parseBytes).expect(200);
    assert.equal(createHash('sha256').update(audio.body).digest('hex') + '.wav', current);
    await verifyAudio(app, newUrl);
  }
});

async function verifyLesson(call, app, lessonId, source) {
  const lesson = await data(call('get', `lessons/${lessonId}`));
  assert.equal(lesson.content.objective, source.objective);
  assert.deepEqual(lesson.content.blocks, source.blocks);
  const stimuli = lesson.content.stimuli;
  assert.equal(stimuli.length, source.stimuli.length);
  for (const { type, mediaUrl, transcript } of stimuli) {
    assert.equal(transcript, undefined);
    if (type === 'audio') await verifyAudio(app, mediaUrl);
  }
  const exercises = await data(call('get', `exercises/lessons/${lessonId}`));
  assert.equal(exercises.length, source.exercises.length);
  assert.ok(exercises.every(({ grading, explanation }) => !grading && !explanation));
  const objective = exercises.flatMap((exercise, index) => source.exercises[index].key
    ? [{ exercise, key: source.exercises[index].key }] : []);
  if (!objective.length) return;
  const contentVersion = lesson.contentVersion;
  const session = await data(call('post', 'practice/sessions', { lessonId, contentVersion, clientRequestId: randomUUID() }));
  for (const { exercise, key } of objective) {
    const feedback = await data(call('post', `exercises/${exercise.id}/attempts`, {
      sessionId: session.id, contentVersion, clientRequestId: randomUUID(),
      value: key.grading.answer ?? key.grading.acceptedSequences[0],
    }));
    assert.equal(feedback.correct, true);
    assert.ok(feedback.explanation);
  }
  const progress = await data(call('get', `lessons/${lessonId}/progress`));
  assert.ok(progress.completedAt);
}

async function verifyExam({ call, app, db, admin, grade, graderId, uploads }, assignment, exam, bank) {
  const attempt = await data(call('post', `assessments/assignments/${assignment.id}/attempts`, { clientRequestId: randomUUID() }));
  const path = `assessments/attempts/${attempt.id}`;
  const content = await data(call('get', `${path}/content`));
  assert.equal(content.listeningMaxPlays, 2);
  assert.deepEqual(content.sections.map(({ skill, durationMinutes, items }) => [skill, durationMinutes, items.length]),
    exam.sections.map(({ skill, minutes, questions }) => [skill, minutes, questions.length]));
  await call('get', `lessons/${bank}`).expect(404);
  await call('get', `exercises/lessons/${bank}`).expect(404);
  const speaking = content.sections.find(({ skill }) => skill === 'speaking');
  let mediaId;
  if (speaking) {
    const clip = await request(app).get(content.sections[0].items[0].stimulus.mediaUrl).buffer().parse(parseBytes).expect(200);
    const durationMs = Math.round(1000 * clip.body.readUInt32LE(40) / clip.body.readUInt32LE(28));
    const upload = await data(call('post', 'pronunciation/media', {
      purpose: 'assessment', contentType: 'audio/wav', sizeBytes: clip.body.length,
      durationMs, consent: true, clientRequestId: randomUUID(),
    }), 201);
    uploads.set(new URL(upload.uploadUrl).pathname.slice(1), clip.body);
    const uploaded = await data(call('post', `pronunciation/media/${upload.id}/complete`, {}));
    assert.equal(uploaded.status, 'ready');
    mediaId = uploaded.id;
  }
  for (const [sectionIndex, section] of content.sections.entries()) {
    for (const [index, item] of section.items.entries()) {
      assert.equal(item.grading, undefined);
      assert.equal(item.explanation, undefined);
      assert.equal(item.stimulus?.transcript, undefined);
      if (section.skill === 'listening') assert.equal(item.stimulus?.type, 'audio');
      if (section.skill === 'reading') assert.ok(item.stimulus?.text);
      if (section.skill === 'writing') assert.equal(item.stimulus?.text, exam.sections[sectionIndex].stimulus?.text);
      const question = exam.sections[sectionIndex].questions[index];
      assert.equal(item.prompt, question.prompt);
      const answer = section.skill === 'speaking' ? { mediaId }
        : { value: section.skill === 'writing' ? 'Bài nộp dùng để kiểm tra luồng chấm.' : question.key.grading.answer };
      await data(call('put', `${path}/responses/${item.id}`, { ...answer, expectedVersion: 0, clientRequestId: randomUUID() }));
    }
  }
  await verifyAudio(app, content.sections[0].items[0].stimulus.mediaUrl);
  const submitted = await data(call('post', `${path}/submit`, { clientRequestId: randomUUID() }));
  if (exam.kind === 'module_final') {
    assert.equal(submitted.status, 'pending_review');
    const pending = await data(call('get', `${path}/result`));
    assert.equal(pending.scoresHidden, true);
    for (const section of content.sections.filter(({ skill }) => ['writing', 'speaking'].includes(skill))) {
      await data(admin('post', `${path}/reviewer`, { reviewerId: graderId, sectionId: section.id }));
      const { rows: [{ criteria }] } = await db.query(
        `SELECT r.criteria FROM learning.learning_rubrics r
        JOIN learning.learning_assessment_sections s ON s.rubric_id = r.id WHERE s.id = $1`, [section.id],
      );
      await data(grade('post', `${path}/rubric`, {
        sectionId: section.id, expectedVersion: 0, criteria: criteria.map(({ id }) => ({ criterionId: id, score: 5 })),
      }));
    }
  } else {
    assert.equal(submitted.status, 'graded');
  }
  const result = await data(call('get', `${path}/result`));
  assert.equal(result.status, 'graded');
  assert.equal(result.totalScore, 100);
  assert.equal(result.passed, true);
  await call('get', `${path}/content`).expect(409);
}

test('foundation curriculum via backend API', async (t) => {
  const uploads = new Map();
  const storage = {
    requireConfigured() {},
    async createUploadUrl(key) { return { url: `https://storage.test/${key}` }; },
    async getObject(key) {
      const bytes = uploads.get(key);
      return bytes ? { sizeBytes: bytes.length, contentType: 'audio/wav' } : null;
    },
  };
  const fixture = await createPilotFixture({ storage, gradingAccounts: true });
  const { db, pool, app, email, password, authoredBy, adminEmail, graderEmail, graderId } = fixture;
  try {
    const call = client(app, await login(app, email, password));
    const admin = client(app, await login(app, adminEmail, password));
    const grade = client(app, await login(app, graderEmail, password));
    for (const language of ['en', 'zh']) {
      for (const batch of await readFoundation(language)) {
        await t.test(`${language} module ${batch.position}: lessons, grammar, listening and exam result`, async () => {
          const run = (actors) => withTransaction((tx) => importFoundationModule(tx, batch, actors), pool);
          const draft = await run({ authoredBy });
          assert.equal(draft.status, 'draft');
          const { courseId, unitId } = draft;
          const base = `lessons?courseId=${courseId}&unitId=${unitId}`;
          if (batch.position === 1) await call('get', base).expect(404);
          else {
            assert.deepEqual((await data(call('get', base))).items, []);
            const visibleUnits = await data(call('get', `courses/${courseId}/units`));
            assert.ok(visibleUnits.every(({ id }) => id !== unitId));
          }
          const published = await run(fixture);
          assert.equal(published.status, 'approved');
          assert.deepEqual(await run(fixture), published);
          const lessons = (await data(call('get', base))).items;
          assert.ok((await data(call('get', `courses/${courseId}/units`))).some(({ id }) => id === unitId));
          const expected = [...batch.lessons, { title: `Ngữ pháp bổ trợ · ${batch.title}` }];
          assert.deepEqual(lessons.map(({ title }) => title), expected.map(({ title }) => title));
          for (const [index, source] of batch.lessons.entries()) await verifyLesson(call, app, lessons[index].id, source);

          // Speaking exercises already use the self-practice flow, rather than objective grading.
          const spoken = batch.lessons.flatMap(({ exercises }) => exercises.filter(({ type }) => type === 'speaking'));
          if (spoken.length) {
            const { items } = await data(call('get', `practice/speaking-prompts?courseId=${courseId}`));
            for (const { prompt } of spoken) {
              const match = items.find((item) => item.prompt === prompt);
              assert.ok(match);
              await data(call('post', 'practice/self-practice', {
                promptId: match.id, skill: 'speaking', practicedAt: new Date().toISOString(),
                durationSeconds: 20, clientRequestId: randomUUID(),
              }));
            }
          }
          const grammar = (await data(call('get', `grammar?languageCode=${language}`))).items;
          const supplementalId = lessons.at(-1).id;
          const supplemental = await data(call('get', `lessons/${supplementalId}`));
          const grammarSession = await data(call('post', 'practice/sessions', {
            lessonId: supplementalId, contentVersion: supplemental.contentVersion, clientRequestId: randomUUID(),
          }));
          for (const point of batch.grammar) {
            const actual = grammar.find(({ title }) => title === point.title);
            assert.ok(actual);
            assert.equal(actual.level, point.level);
            assert.deepEqual(actual.examples, point.examples);
            const questions = await data(call('get', `grammar/${actual.id}/exercises`));
            assert.deepEqual(questions.map(({ prompt }) => prompt), point.questions.map(({ prompt }) => prompt));
            assert.ok(questions.every(({ lessonId }) => lessonId === supplementalId));
            for (const [index, item] of questions.entries()) {
              const feedback = await data(call('post', `exercises/${item.id}/attempts`, {
                sessionId: grammarSession.id, contentVersion: supplemental.contentVersion, clientRequestId: randomUUID(),
                value: point.questions[index].key.grading.answer,
              }));
              assert.equal(feedback.correct, true);
              assert.equal(feedback.explanation, point.explanation);
            }
          }
          assert.ok((await data(call('get', `lessons/${supplementalId}/progress`))).completedAt);
          const assignments = await data(call('get', 'assessments/assignments/me'));
          const exams = (await data(call('get', `assessments?courseId=${courseId}`))).items;
          for (const exam of batch.assessments) {
            const record = exams.find(({ title }) => title === exam.title);
            assert.equal(record.type, exam.kind);
            const assignment = assignments.find(({ assessmentId }) => assessmentId === record.id);
            assert.ok(assignment);
            const { rows: [{ id: bank }] } = await db.query(
              'SELECT id FROM learning.learning_lessons WHERE course_id = $1 AND stable_key = $2',
              [courseId, `${exam.key}-bank`],
            );
            await verifyExam({ call, app, db, admin, grade, graderId, uploads }, assignment, exam, bank);
          }
        });
      }
    }
  } finally {
    await db.close();
  }
});
