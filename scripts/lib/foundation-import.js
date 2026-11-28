import { randomUUID } from 'node:crypto';
import { insert, requireImportActors } from './curriculum-pilot.js';
import { sha256 } from './foundation-data.js';

const sourceUrl = 'https://github.com/BTLNam4/Learning_Language_App/blob/main/docs/bao-cao-phan-tich-thiet-ke-he-thong.html';
const edition = 'foundation-v1';
const rubricCriteria = {
  writing: [
    ['Hoàn thành nhiệm vụ', 'Trả lời các yêu cầu của đề bằng chi tiết phù hợp.'],
    ['Mạch lạc', 'Tổ chức ý theo trật tự người đọc theo dõi được.'],
    ['Từ vựng', 'Chọn từ đúng nghĩa và phù hợp ngữ cảnh.'],
    ['Ngữ pháp', 'Dùng cấu trúc câu và dấu câu rõ ràng.'],
  ],
  speaking: [
    ['Hoàn thành nhiệm vụ', 'Trả lời các yêu cầu của đề bằng chi tiết phù hợp.'],
    ['Phát âm và độ dễ hiểu', 'Phát âm rõ, gồm thanh điệu ở bài tiếng Trung.'],
    ['Trôi chảy và mạch lạc', 'Sắp xếp ý và ngắt nghỉ để người nghe theo kịp.'],
    ['Từ vựng và ngữ pháp', 'Chọn từ và cấu trúc phù hợp ngữ cảnh.'],
  ],
};
const rubricLevels = [
  'Không có bằng chứng để đánh giá tiêu chí.',
  'Chỉ thể hiện được một phần rất nhỏ. Lỗi cản trở hiểu.',
  'Thể hiện được một phần và thường xuyên có lỗi hoặc thiếu sót.',
  'Đáp ứng yêu cầu cơ bản. Có thể hiểu được phần chính.',
  'Đáp ứng phần lớn yêu cầu với lỗi nhỏ ít ảnh hưởng.',
  'Đáp ứng đầy đủ, rõ ràng và nhất quán ở mức của mô-đun.',
];

async function findOrCreateCourse(db, batch, importId, slug) {
  const { language, framework, sourceHash, courseTitle } = batch;
  const current = (await db.query(
    `SELECT c.id, c.title, cv.edition, cv.framework_code, c.language_code, c.status
    FROM learning.learning_courses c JOIN learning.learning_curriculum_versions cv ON cv.id = c.curriculum_id
    WHERE c.slug = $1`, [slug],
  )).rows[0];
  if (current) {
    if (current.edition !== edition || current.framework_code !== framework ||
        current.language_code !== language || current.title !== courseTitle || current.status === 'archived') {
      throw new Error(`Existing course does not match ${slug}`);
    }
    return current.id;
  }
  const curriculumId = await insert(db, 'learning_curriculum_versions', {
    language_code: language, framework_code: framework, edition, source_url: sourceUrl,
    retrieved_on: '2026-11-28', source_hash: sourceHash,
  });
  return insert(db, 'learning_courses', {
    curriculum_id: curriculumId, language_code: language, slug, title: courseTitle,
    description: 'Bài học và đề kiểm tra nội bộ được biên soạn cho người học tiếng Việt.', import_id: importId,
  });
}

async function addExercise(db, exercise, fields, position) {
  const { key, options, ...row } = exercise;
  const exerciseId = await insert(db, 'learning_exercises', {
    difficulty: 'basic', estimated_minutes: 1, guidance: {}, ...row, ...fields, position,
    options: JSON.stringify(options),
  });
  if (key) await db.query(
    `INSERT INTO learning.learning_exercise_keys (exercise_id, grading, explanation, normalization_policy)
    VALUES ($1, $2, $3, $4)`,
    [exerciseId, key.grading, key.explanation, key.normalization_policy ?? {}],
  );
  return exerciseId;
}

async function addLexemes(db, lexemes, lessonId, language, importId) {
  for (const [index, { meanings, ...lexeme }] of lexemes.entries()) {
    let lexemeId = (await db.query(
      'SELECT id FROM learning.learning_lexemes WHERE language_code = $1 AND stable_key = $2',
      [language, lexeme.stable_key],
    )).rows[0]?.id;
    if (!lexemeId) {
      lexemeId = await insert(db, 'learning_lexemes', { ...lexeme, language_code: language, import_id: importId });
      for (const meaning of meanings) {
        await insert(db, 'learning_meanings', { ...meaning, lexeme_id: lexemeId });
      }
    }
    await db.query(
      `INSERT INTO learning.learning_lesson_lexemes (lesson_id, lexeme_id, language_code, position)
      VALUES ($1, $2, $3, $4)`, [lessonId, lexemeId, language, index + 1],
    );
  }
}

async function addLesson(db, lesson, fields) {
  const { key, title, skill, minutes, objective, blocks, stimuli, exercises, lexemes, position } = lesson;
  const lessonId = await insert(db, 'learning_lessons', {
    ...fields, stable_key: key, title, skill, position, estimated_minutes: minutes, content: { objective, blocks, stimuli },
  });
  const exerciseFields = { course_id: fields.course_id, language_code: fields.language_code, lesson_id: lessonId };
  let exercisePosition = 0;
  for (const exercise of exercises) await addExercise(db, exercise, exerciseFields, ++exercisePosition);
  await addLexemes(db, lexemes, lessonId, fields.language_code, fields.import_id);
}

async function addGrammarLesson(db, batch, fields) {
  const lessonId = await insert(db, 'learning_lessons', {
    ...fields, stable_key: `foundation-grammar-${batch.position}`, title: `Ngữ pháp bổ trợ · ${batch.title}`,
    purpose: 'supplementary', skill: 'grammar', position: batch.lessons.length + 1,
    estimated_minutes: batch.grammar.length * 5,
    content: {
      objective: 'Ôn các cấu trúc của mô-đun qua ví dụ và câu luyện.',
      blocks: batch.grammar.map(({ title, explanation }) => ({ type: 'text', text: `${title}\n${explanation}` })),
    },
  });
  let exercisePosition = 0;
  for (const point of batch.grammar) {
    const grammarId = await insert(db, 'learning_grammar_points', {
      language_code: fields.language_code, import_id: fields.import_id,
      stable_key: `foundation-${point.key}`, title: point.title, difficulty: point.level,
      explanation: point.explanation, examples: JSON.stringify(point.examples),
    });
    for (const question of point.questions) {
      await addExercise(db, question, {
        course_id: fields.course_id, language_code: fields.language_code, lesson_id: lessonId,
        skill: 'grammar', difficulty: point.level, grammar_point_id: grammarId,
        guidance: { vi: 'Chọn phương án phù hợp với ngữ cảnh.' },
      }, ++exercisePosition);
    }
  }
}

async function addAssessment(db, assessment, fields, position) {
  const { key, kind, title, sections } = assessment;
  const items = sections.map((section) => ({
    ...section, stimulus: section.stimulus && { ...section.stimulus, id: randomUUID() },
  }));
  const duration = items.reduce((sum, { minutes }) => sum + minutes, 0);
  const bankId = await insert(db, 'learning_lessons', {
    ...fields, stable_key: `${key}-bank`, title, skill: 'mixed', purpose: 'assessment_bank',
    // The lesson positions in this module are independent of the assessment banks.
    position: position + 100, estimated_minutes: duration,
    content: { stimuli: items.flatMap(({ stimulus }) => stimulus ? [stimulus] : []) },
  });
  const assessmentId = await insert(db, 'learning_assessments', {
    course_id: fields.course_id, unit_id: kind === 'module_final' ? fields.unit_id : null,
    stable_key: key, revision: fields.revision, title, kind, import_id: fields.import_id,
    blueprint_key: `${fields.language_code}-${kind}-foundation`, blueprint_version: 1,
    blueprint: { sections: sections.map(({ skill, minutes, questions }) => ({
      skill, minutes, items: questions.length, difficulty: 'basic',
    })) },
    listening_policy: { maxPlays: 2, transcript: 'after_submit' },
    duration_minutes: duration,
  });
  let exercisePosition = 0;
  for (const [index, { skill, minutes, stimulus, questions }] of items.entries()) {
    const criteria = rubricCriteria[skill];
    const rubricId = criteria && await insert(db, 'learning_rubrics', {
      skill, stable_key: `${key}-${skill}`, version: 1, import_id: fields.import_id,
      criteria: JSON.stringify(criteria.map(([title, description]) => ({
        id: randomUUID(), title, description, levels: rubricLevels,
      }))),
    });
    const sectionId = await insert(db, 'learning_assessment_sections', {
      assessment_id: assessmentId, course_id: fields.course_id, skill, rubric_id: rubricId ?? null,
      position: index + 1, duration_minutes: minutes,
    });
    for (const [itemIndex, exercise] of questions.entries()) {
      const exerciseId = await addExercise(db, exercise, {
        lesson_id: bankId, course_id: fields.course_id, language_code: fields.language_code,
        skill, stimulus_id: stimulus?.id ?? null,
      }, ++exercisePosition);
      await insert(db, 'learning_assessment_items', {
        assessment_id: assessmentId, course_id: fields.course_id, section_id: sectionId, exercise_id: exerciseId,
        points: 1, position: itemIndex + 1,
      });
    }
  }
}

async function createBatch(db, batch, { authoredBy }, slug, manifestKey, hash) {
  const importId = await insert(db, 'learning_content_imports', {
    manifest_key: manifestKey, manifest_hash: hash, authored_by: authoredBy,
    source_references: JSON.stringify([
      { type: 'project', url: sourceUrl, language: batch.language, module: batch.position },
      { type: 'speech_synthesis', name: 'eSpeak NG', url: 'https://github.com/espeak-ng/espeak-ng/releases' },
    ]),
  });
  const courseId = await findOrCreateCourse(db, batch, importId, slug);
  const unitId = await insert(db, 'learning_units', {
    course_id: courseId, import_id: importId, title: batch.title, position: batch.position,
  });
  const fields = { course_id: courseId, unit_id: unitId, language_code: batch.language, import_id: importId, revision: 1 };
  for (const lesson of batch.lessons) await addLesson(db, lesson, fields);
  await addGrammarLesson(db, batch, fields);
  for (const [index, assessment] of batch.assessments.entries()) await addAssessment(db, assessment, fields, index + 1);
  return { importId, status: 'draft', courseId, unitId };
}

async function publish(db, { importId, courseId }, reviewedBy) {
  await db.query(
    "UPDATE learning.learning_content_imports SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1",
    [importId, reviewedBy],
  );
  await db.query("UPDATE learning.learning_courses SET status = 'published' WHERE id = $1 AND status = 'draft'", [courseId]);
  for (const table of ['learning_lessons', 'learning_assessments']) {
    await db.query(
      `UPDATE learning.${table} SET status = 'published', published_at = now() WHERE import_id = $1 AND status = 'draft'`,
      [importId],
    );
  }
}

async function assignForTesting(db, { importId, courseId }, learnerId) {
  await db.query(
    `INSERT INTO learning.learning_enrollments (user_id, course_id) VALUES ($1, $2)
    ON CONFLICT (user_id, course_id) DO NOTHING`, [learnerId, courseId],
  );
  await db.query(
    `INSERT INTO learning.learning_assessment_assignments
      (assessment_id, user_id, course_id, occurrence_key, opens_at, due_at)
    SELECT a.id, $2, a.course_id, a.stable_key || ':foundation-v1', now(), now() + interval '7 days'
    FROM learning.learning_assessments a WHERE a.import_id = $1 AND a.status = 'published'
    ON CONFLICT (user_id, course_id, occurrence_key) DO NOTHING`, [importId, learnerId],
  );
}

// Call under one transaction per module so a failed module can be retried independently.
export async function importFoundationModule(db, batch, actors) {
  await db.query('SELECT pg_advisory_xact_lock(16092026, 32)');
  await requireImportActors(db, actors);
  const { reviewedBy, learnerId } = actors;
  const slug = `curriculum-foundation-${batch.language}`;
  const manifestKey = `${slug}-${batch.position}:v1`;
  const { sourceHash: _sourceHash, ...moduleContent } = batch;
  const hash = sha256(JSON.stringify(moduleContent));
  const { rows } = await db.query(
    `SELECT i.id AS "importId", i.status, i.manifest_hash AS hash, c.id AS "courseId", u.id AS "unitId"
    FROM learning.learning_content_imports i
    LEFT JOIN learning.learning_courses c ON c.slug = $2
    LEFT JOIN learning.learning_units u ON u.course_id = c.id AND u.position = $3 AND u.import_id = i.id
    WHERE i.manifest_key = $1`, [manifestKey, slug, batch.position],
  );
  if (rows.length > 1 || (rows.length === 1 && (
    rows[0].hash !== hash || !['draft', 'approved'].includes(rows[0].status) || !rows[0].unitId
  ))) throw new Error(`Conflicting module ${manifestKey}`);
  const { hash: _hash, ...result } = rows[0] ?? await createBatch(db, batch, actors, slug, manifestKey, hash);
  if (reviewedBy && result.status === 'draft') {
    await publish(db, result, reviewedBy);
    result.status = 'approved';
  }
  if (learnerId) await assignForTesting(db, result, learnerId);
  return { language: batch.language, position: batch.position, ...result };
}
