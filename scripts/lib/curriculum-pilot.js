import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const text = (max) => z.string().trim().min(1).max(max);
const question = z.object({
  prompt: text(2000),
  options: z.array(text(500)).min(2).max(8),
  pinyin: z.array(text(200)).optional(),
  answer: z.union([z.int().nonnegative(), z.array(z.int().nonnegative())]),
  explanation: text(2000),
}).refine(({ options, pinyin, answer }) => {
  if (new Set(options).size !== options.length || (pinyin && pinyin.length !== options.length)) return false;
  if (!Array.isArray(answer)) return answer < options.length;
  return answer.length === options.length && new Set(answer).size === answer.length &&
    answer.every((index) => index < options.length);
}, 'Options, pinyin and answer must agree');

const pilot = z.object({
  language: z.enum(['en', 'zh']),
  framework: z.enum(['ielts_academic', 'hsk']),
  courseTitle: text(200),
  unitTitle: text(200),
  lesson: z.object({
    key: text(40), title: text(200), objective: text(2000),
    blocks: z.array(z.object({ type: z.enum(['context', 'example', 'strategy']), text: text(10000) })).min(1),
  }),
  grammar: z.object({
    key: text(80), title: text(200), explanation: text(10000), examples: z.array(text(2000)).min(2),
  }),
  practice: z.array(question).length(5),
  assessment: z.object({
    title: text(200),
    sections: z.array(z.object({
      skill: z.enum(['grammar', 'vocabulary', 'reading']),
      minutes: z.int().positive(),
      text: text(10000).optional(),
      questions: z.array(question).min(1),
    })).length(3),
  }),
}).refine(({ language, framework, practice, assessment }) => {
  const { sections } = assessment;
  const examQuestions = sections.flatMap(({ questions }) => questions);
  const prompts = [...practice, ...examQuestions].map(({ prompt }) => prompt);
  return framework === (language === 'en' ? 'ielts_academic' : 'hsk') &&
    new Set(sections.map(({ skill }) => skill)).size === sections.length &&
    sections.every(({ skill, text }) => (skill === 'reading') === Boolean(text)) &&
    sections.reduce((sum, { minutes }) => sum + minutes, 0) === 20 &&
    examQuestions.length === 10 && new Set(prompts).size === prompts.length;
}, 'Pilot requires distinct practice and exam questions and a 20-minute, 10-item exam');

export async function readPilots() {
  return Promise.all(['en', 'zh'].map(async (language) => {
    const path = new URL(`../../data/curriculum/pilot/${language}.json`, import.meta.url);
    const data = pilot.parse(JSON.parse(await readFile(path, 'utf8')));
    if (data.language !== language) throw new Error(`Wrong language in ${language}.json`);
    return data;
  }));
}

export async function insert(db, table, row) {
  const columns = Object.keys(row);
  const params = columns.map((_, index) => `$${index + 1}`);
  const { rows } = await db.query(
    `INSERT INTO learning.${table} (${columns.join(', ')}) VALUES (${params.join(', ')}) RETURNING id`,
    Object.values(row),
  );
  return rows[0].id;
}

async function insertExercise(db, question, context, position) {
  const options = question.options.map((text, index) => ({
    id: `o${index + 1}`,
    text,
    ...(question.pinyin ? { pinyin: question.pinyin[index] } : {}),
  }));
  const ordering = Array.isArray(question.answer);
  const id = await insert(db, 'learning_exercises', {
    ...context,
    position,
    estimated_minutes: 1,
    difficulty: 'basic',
    type: ordering ? 'ordering' : 'multiple_choice',
    prompt: question.prompt,
    options: JSON.stringify(options),
    guidance: { vi: ordering ? 'Xếp các cụm theo thứ tự.' : 'Chọn một đáp án.' },
  });
  const grading = ordering
    ? {
      acceptedSequences: [question.answer.map((index) => options[index].id)],
      correctSentence: question.answer.map((index) => options[index].text).join(' '),
    }
    : { answer: options[question.answer].id };
  await db.query(
    'INSERT INTO learning.learning_exercise_keys (exercise_id, grading, explanation) VALUES ($1, $2, $3)',
    [id, grading, question.explanation],
  );
  return id;
}

async function insertPilot(db, data, authoredBy) {
  const { language, framework, lesson, grammar, practice, assessment } = data;
  const slug = `curriculum-pilot-${language}`;
  const hash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const existing = (await db.query(
    `SELECT c.id AS "courseId", i.id AS "importId", i.manifest_hash AS hash, i.status,
      l.id AS "lessonId", bank.id AS "bankId", a.id AS "assessmentId", g.id AS "grammarId"
    FROM learning.learning_courses c
    LEFT JOIN learning.learning_content_imports i ON i.id = c.import_id AND i.manifest_key = c.slug
    LEFT JOIN learning.learning_lessons l ON l.import_id = i.id AND l.course_id = c.id
      AND l.stable_key = $2 AND l.revision = 1
    LEFT JOIN learning.learning_lessons bank ON bank.import_id = i.id AND bank.course_id = c.id
      AND bank.stable_key = 'pilot-assessment-bank' AND bank.revision = 1
    LEFT JOIN learning.learning_assessments a ON a.import_id = i.id AND a.course_id = c.id
      AND a.stable_key = 'pilot-periodic' AND a.revision = 1
    LEFT JOIN learning.learning_grammar_points g ON g.import_id = i.id AND g.stable_key = $3 AND g.language_code = $4
    WHERE c.slug = $1`,
    [slug, lesson.key, grammar.key, language],
  )).rows[0];
  if (existing) {
    if (existing.hash !== hash || !['draft', 'approved'].includes(existing.status) ||
        !existing.lessonId || !existing.bankId || !existing.assessmentId || !existing.grammarId) {
      throw new Error(`Conflicting or incomplete pilot ${slug}`);
    }
    const { hash: _hash, ...result } = existing;
    return { language, ...result };
  }

  const source = 'https://github.com/BTLNam4/Learning_Language_App/blob/main/docs/bao-cao-phan-tich-thiet-ke-he-thong.html';
  const importId = await insert(db, 'learning_content_imports', {
    manifest_key: slug, manifest_hash: hash,
    source_references: JSON.stringify([{ type: 'project', title: 'Đề cương học liệu nền tảng', lessonKey: lesson.key }]),
    authored_by: authoredBy,
  });
  const curriculumId = await insert(db, 'learning_curriculum_versions', {
    language_code: language, framework_code: framework, edition: 'curriculum-pilot-v1',
    source_url: source, source_hash: hash, retrieved_on: '2026-11-28',
  });
  const courseId = await insert(db, 'learning_courses', {
    curriculum_id: curriculumId, language_code: language, slug, title: data.courseTitle, import_id: importId,
  });
  const unitId = await insert(db, 'learning_units', { course_id: courseId, title: data.unitTitle, position: 1 });
  const lessonFields = { course_id: courseId, language_code: language, unit_id: unitId, import_id: importId, revision: 1 };
  const lessonId = await insert(db, 'learning_lessons', {
    ...lessonFields, stable_key: lesson.key, title: lesson.title, skill: 'grammar', position: 1, estimated_minutes: 12,
    content: { objective: lesson.objective, blocks: lesson.blocks },
  });
  const grammarId = await insert(db, 'learning_grammar_points', {
    language_code: language, import_id: importId, stable_key: grammar.key, title: grammar.title,
    difficulty: 'basic', explanation: grammar.explanation, examples: JSON.stringify(grammar.examples),
  });
  const exerciseFields = { course_id: courseId, language_code: language };
  for (const [index, question] of practice.entries()) {
    await insertExercise(db, question, {
      ...exerciseFields, lesson_id: lessonId, grammar_point_id: grammarId, skill: 'grammar',
    }, index + 1);
  }

  const stimuli = [];
  for (const section of assessment.sections) {
    if (section.text) {
      const { rows: [{ id }] } = await db.query('SELECT gen_random_uuid() AS id');
      stimuli.push({ id, type: 'text', text: section.text });
    }
  }
  const bankId = await insert(db, 'learning_lessons', {
    ...lessonFields, stable_key: 'pilot-assessment-bank', title: assessment.title, skill: 'mixed',
    purpose: 'assessment_bank', position: 2, estimated_minutes: 20, content: { stimuli },
  });
  const assessmentId = await insert(db, 'learning_assessments', {
    course_id: courseId, stable_key: 'pilot-periodic', revision: 1, kind: 'periodic',
    blueprint_key: slug, blueprint_version: 1,
    blueprint: { sections: assessment.sections.map(({ skill, minutes, questions }) => ({ skill, minutes, items: questions.length })) },
    duration_minutes: 20, title: assessment.title, import_id: importId,
  });
  let exercisePosition = 0;
  let stimulusIndex = 0;
  for (const [sectionIndex, section] of assessment.sections.entries()) {
    const sectionId = await insert(db, 'learning_assessment_sections', {
      assessment_id: assessmentId, course_id: courseId, skill: section.skill,
      duration_minutes: section.minutes, position: sectionIndex + 1,
    });
    const stimulusId = section.text ? stimuli[stimulusIndex++].id : null;
    for (const [index, question] of section.questions.entries()) {
      const exerciseId = await insertExercise(db, question, {
        ...exerciseFields, lesson_id: bankId, stimulus_id: stimulusId, skill: section.skill,
      }, ++exercisePosition);
      await insert(db, 'learning_assessment_items', {
        assessment_id: assessmentId, section_id: sectionId, course_id: courseId,
        exercise_id: exerciseId, position: index + 1, points: 1,
      });
    }
  }
  return { language, status: 'draft', courseId, importId, lessonId, bankId, grammarId, assessmentId };
}

async function publishPilot(db, result, reviewedBy) {
  if (result.status === 'approved') return;
  await db.query(
    `UPDATE learning.learning_content_imports SET status = 'approved', reviewed_by = $2, reviewed_at = now()
    WHERE id = $1 AND status = 'draft'`,
    [result.importId, reviewedBy],
  );
  await db.query("UPDATE learning.learning_courses SET status = 'published' WHERE id = $1", [result.courseId]);
  await db.query(
    "UPDATE learning.learning_lessons SET status = 'published', published_at = now() WHERE id IN ($1, $2)",
    [result.lessonId, result.bankId],
  );
  await db.query(
    "UPDATE learning.learning_assessments SET status = 'published', published_at = now() WHERE id = $1",
    [result.assessmentId],
  );
  result.status = 'approved';
}

async function assignPilot(db, result, learnerId) {
  await db.query(
    `INSERT INTO learning.learning_enrollments (user_id, course_id) VALUES ($1, $2)
    ON CONFLICT (user_id, course_id) DO NOTHING`,
    [learnerId, result.courseId],
  );
  const { rows } = await db.query(
    `INSERT INTO learning.learning_assessment_assignments
      (assessment_id, user_id, course_id, occurrence_key, opens_at, due_at)
    VALUES ($1, $2, $3, 'curriculum-pilot-v1', now(), now() + interval '7 days')
    ON CONFLICT (user_id, course_id, occurrence_key) DO NOTHING RETURNING id`,
    [result.assessmentId, learnerId, result.courseId],
  );
  result.assignmentId = rows[0]?.id ?? (await db.query(
    `SELECT id FROM learning.learning_assessment_assignments WHERE user_id = $1 AND course_id = $2
    AND assessment_id = $3 AND occurrence_key = 'curriculum-pilot-v1'`,
    [learnerId, result.courseId, result.assessmentId],
  )).rows[0]?.id;
  if (!result.assignmentId) throw new Error(`Conflicting assignment for ${result.language}`);
}

export async function requireImportActors(db, { authoredBy, reviewedBy, learnerId }) {
  if (!authoredBy) throw new Error('Author is required');
  if (reviewedBy && reviewedBy === authoredBy) throw new Error('Author and reviewer must differ');
  if (learnerId && !reviewedBy) throw new Error('Publication is required before assignment');
  for (const [id, role] of [[authoredBy, 'content_admin'], [reviewedBy, 'content_admin'], [learnerId, 'learner']]) {
    if (!id) continue;
    const { rows } = await db.query(
      `SELECT u.id FROM learning.learning_users u JOIN learning.learning_user_roles r ON r.user_id = u.id
      WHERE u.id = $1 AND u.status = 'active' AND r.role = $2`,
      [id, role],
    );
    if (!rows.length) throw new Error(`Expected active user with role ${role}`);
  }
}

// The caller owns the transaction, including the rollback on a dry run.
export async function importPilots(db, actors) {
  const { authoredBy, reviewedBy, learnerId } = actors;
  const data = await readPilots();
  await db.query('SELECT pg_advisory_xact_lock(16092026, 31)');
  await requireImportActors(db, actors);
  const results = [];
  for (const dataset of data) {
    const result = await insertPilot(db, dataset, authoredBy);
    if (reviewedBy) await publishPilot(db, result, reviewedBy);
    if (learnerId) await assignPilot(db, result, learnerId);
    results.push(result);
  }
  return results;
}
