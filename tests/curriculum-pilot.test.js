import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import request from 'supertest';
import { importPilots, readPilots } from '../scripts/lib/curriculum-pilot.js';
import { withTransaction } from '../src/database/transaction.js';
import { createPilotFixture } from './helpers/curriculum-pilot-fixture.js';

test('pilot imports stay hidden until review and support both learning and assessment flows', async () => {
  const fixture = await createPilotFixture();
  const { db, pool, app, email, password, authoredBy, reviewedBy, learnerId } = fixture;
  try {
    const login = await request(app).post('/api/v2/auth/login').send({ email, password }).expect(200);
    const token = login.body.data.accessToken;
    const call = (method, path, body) => {
      const req = request(app)[method](`/api/v2/${path}`).set('Authorization', `Bearer ${token}`);
      return body ? req.send(body) : req;
    };
    await db.query('BEGIN');
    await importPilots(db, { authoredBy, reviewedBy, learnerId });
    await db.query('ROLLBACK');
    const afterRollback = await db.query('SELECT id FROM learning.learning_courses WHERE slug LIKE $1', ['curriculum-pilot-%']);
    assert.equal(afterRollback.rows.length, 0);
    const draft = await withTransaction((client) => importPilots(client, { authoredBy }), pool);
    for (const { lessonId, grammarId } of draft) {
      await call('get', `lessons/${lessonId}`).expect(404);
      await call('get', `grammar/${grammarId}`).expect(404);
    }
    const publish = () => withTransaction((client) => importPilots(client, { authoredBy, reviewedBy, learnerId }), pool);
    const published = await publish();
    assert.deepEqual(await publish(), published);
    const datasets = await readPilots();
    const assignments = (await call('get', 'assessments/assignments/me').expect(200)).body.data;
    assert.equal(assignments.length, 2);

    for (const result of published) {
      const { language, courseId, lessonId, grammarId, assessmentId, assignmentId } = result;
      const dataset = datasets.find((entry) => entry.language === language);
      assert.ok(assignments.some(({ id }) => id === assignmentId));
      const lessons = (await call('get', `lessons?courseId=${courseId}`).expect(200)).body.data.items;
      assert.deepEqual(lessons.map(({ id }) => id), [lessonId]);
      const lesson = (await call('get', `lessons/${lessonId}`).expect(200)).body.data;
      assert.equal(lesson.content.objective, dataset.lesson.objective);
      assert.deepEqual(lesson.content.blocks, dataset.lesson.blocks);
      const grammar = (await call('get', `grammar/${grammarId}`).expect(200)).body.data;
      assert.deepEqual(grammar.examples, dataset.grammar.examples);
      const exercises = (await call('get', `exercises/lessons/${lessonId}`).expect(200)).body.data;
      const linked = (await call('get', `grammar/${grammarId}/exercises`).expect(200)).body.data;
      assert.equal(exercises.length, 5);
      assert.deepEqual(linked.map(({ id }) => id), exercises.map(({ id }) => id));
      assert.ok(exercises.every((item) => !item.grading && !item.explanation));

      const contentVersion = lesson.contentVersion;
      const session = (await call('post', 'practice/sessions', {
        lessonId, contentVersion, clientRequestId: randomUUID(),
      }).expect(200)).body.data;
      for (const [index, exercise] of exercises.entries()) {
        const { answer, explanation } = dataset.practice[index];
        const value = Array.isArray(answer) ? answer.map((i) => exercise.options[i].id) : exercise.options[answer].id;
        const feedback = (await call('post', `exercises/${exercise.id}/attempts`, {
          sessionId: session.id, contentVersion, value, clientRequestId: randomUUID(),
        }).expect(200)).body.data;
        assert.equal(feedback.correct, true);
        assert.equal(feedback.explanation, explanation);
      }
      const progress = (await call('get', `lessons/${lessonId}/progress`).expect(200)).body.data;
      assert.ok(progress.completedAt);
      const attempt = (await call('post', `assessments/assignments/${assignmentId}/attempts`, {
        clientRequestId: randomUUID(),
      }).expect(200)).body.data;
      const exam = (await call('get', `assessments/attempts/${attempt.id}/content`).expect(200)).body.data;
      assert.equal(exam.assessmentId, assessmentId);
      assert.equal(exam.sections.flatMap(({ items }) => items).length, 10);
      assert.ok(exam.sections.find(({ skill }) => skill === 'reading').items.every(({ stimulus }) => stimulus.text));
      for (const [sectionIndex, section] of exam.sections.entries()) {
        for (const [itemIndex, item] of section.items.entries()) {
          assert.equal(item.grading, undefined);
          assert.equal(item.explanation, undefined);
          const { answer } = dataset.assessment.sections[sectionIndex].questions[itemIndex];
          await call('put', `assessments/attempts/${attempt.id}/responses/${item.id}`, {
            value: item.options[answer].id, expectedVersion: 0, clientRequestId: randomUUID(),
          }).expect(200);
        }
      }
      await call('post', `assessments/attempts/${attempt.id}/submit`, { clientRequestId: randomUUID() }).expect(200);
      const scored = (await call('get', `assessments/attempts/${attempt.id}/result`).expect(200)).body.data;
      assert.equal(scored.status, 'graded');
      assert.equal(scored.totalScore, 100);
      assert.equal(scored.passed, true);
    }
  } finally {
    await db.close();
  }
});
