import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const root = new URL('../../data/curriculum/foundation/', import.meta.url);
const read = async (file) => JSON.parse(await readFile(new URL(file, root), 'utf8'));
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const text = z.string().trim().min(1);
const difficulty = z.enum(['basic', 'intermediate', 'advanced']);
const choice = z.tuple([text, text, text, text]).refine(([, ...options]) => new Set(options).size === 3);
const explanations = z.record(z.string(), z.tuple([text, text, text]));
const grammar = z.array(z.tuple([text, difficulty, text, text, text, z.array(text).min(2), z.array(choice).length(5)]))
  .length(9);
const exam = z.object({
  unit: z.int().positive(),
  key: z.string().regex(/^(en|zh)-(periodic|final)-[1-3]$/),
  kind: z.enum(['periodic', 'module_final']),
  title: text,
  listening: z.object({ lines: z.array(text).min(1), questions: z.array(choice) }),
  reading: z.object({ text, questions: z.array(choice) }),
  writing: text.optional(),
  writingUsesReading: z.boolean().optional(),
  speaking: text.optional(),
  grammar: z.array(choice).optional(),
  vocabulary: z.array(choice).optional(),
}).refine((row) => row.kind === 'periodic'
  ? row.grammar?.length === 2 && row.vocabulary?.length === 2 && !row.writing && !row.speaking && !row.writingUsesReading &&
    row.listening.questions.length === 3 && row.reading.questions.length === 3
  : row.writing && row.speaking && !row.grammar && !row.vocabulary &&
    row.listening.questions.length === 5 && row.reading.questions.length === 5);
const audioEntry = z.object({
  file: z.string().regex(/^[a-f0-9]{64}\.wav$/),
  transcriptSha256: sha,
  durationSeconds: z.number().min(1).max(120),
});
const courses = {
  en: {
    framework: 'ielts_academic', title: 'IELTS Academic · Nền tảng',
    units: ['Học tập trong khuôn viên', 'Dự án và thuyết trình'],
  },
  zh: {
    framework: 'hsk', title: 'Tiếng Trung · Nền tảng theo HSK 3.0',
    units: ['Gặp gỡ và giới thiệu', 'Gia đình và hoạt động hằng ngày', 'Đồ vật, sở thích và lớp học'],
  },
};

async function audioStimulus(index, key, transcript, genre = 'other') {
  const entry = audioEntry.parse(index[key]);
  if (entry.transcriptSha256 !== sha256(transcript)) throw new Error(`${key}: transcript changed; rebuild audio`);
  const bytes = await readFile(new URL(`audio/${entry.file}`, root));
  if (entry.file !== `${sha256(bytes)}.wav` || bytes.length < 44 ||
      bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${key}: invalid audio asset`);
  }
  return { type: 'audio', genre, mediaPath: `/media/curriculum/${entry.file}`, transcript };
}

function choices(rows, explanation, offset = 0) {
  return rows.map(([prompt, ...answers], index) => {
    const shift = (offset + index) % answers.length;
    const ordered = answers.slice(shift).concat(answers.slice(0, shift));
    const options = ordered.map((value, position) => ({ id: `o${position + 1}`, text: value }));
    return {
      type: 'multiple_choice', prompt, options,
      key: {
        grading: { answer: options[(answers.length - shift) % answers.length].id },
        explanation: explanation ?? `Đáp án: ${answers[0]}.`,
      },
    };
  });
}

async function examSections(exam, index) {
  const { kind, listening, reading } = exam;
  const final = kind === 'module_final';
  const listeningStimulus = await audioStimulus(index, exam.key, listening.lines.join('\n'),
    listening.lines.length > 1 ? 'dialogue' : 'other');
  const sections = [
    { skill: 'listening', minutes: final ? 8 : 6, stimulus: listeningStimulus, questions: choices(listening.questions) },
    { skill: 'reading', minutes: final ? 8 : 6, stimulus: { type: 'text', text: reading.text }, questions: choices(reading.questions, null, 1) },
  ];
  if (final) {
    for (const skill of ['writing', 'speaking']) {
      sections.push({
        skill, minutes: 12,
        ...(skill === 'writing' && exam.writingUsesReading ? { stimulus: { type: 'text', text: reading.text } } : {}),
        questions: [{ type: skill, prompt: exam[skill], options: [] }],
      });
    }
  } else {
    for (const skill of ['grammar', 'vocabulary']) {
      sections.push({ skill, minutes: 4, questions: choices(exam[skill], null, 2) });
    }
  }
  return sections;
}

function validateExercise(exercise, stimuli, key) {
  const ids = exercise.options.map((option) => option.id);
  if (ids.length !== new Set(ids).size || (exercise.stimulus_id && !stimuli.some(({ id }) => id === exercise.stimulus_id))) {
    throw new Error(`${key}: invalid options or stimulus reference`);
  }
  if (exercise.type === 'speaking' && ids.length === 0 && !exercise.key) return;
  const grading = exercise.key?.grading;
  const sequence = grading?.acceptedSequences?.[0];
  if (exercise.type === 'multiple_choice' && ids.includes(grading?.answer)) return;
  if (exercise.type === 'ordering' && sequence?.length === ids.length &&
      new Set(sequence).size === ids.length && sequence.every((id) => ids.includes(id))) return;
  throw new Error(`${key}: invalid source answer`);
}

export async function readFoundation(language) {
  if (language !== 'en' && language !== 'zh') throw new Error('Language must be en or zh');
  const course = courses[language];
  const [source, notes, points, exams, index] = await Promise.all([
    read(`${language}-source.json`), read(`${language}-lessons.json`).then((rows) => explanations.parse(rows)),
    read(`${language}-grammar.json`).then((rows) => grammar.parse(rows)),
    read(`${language}-assessments.json`).then((rows) => z.array(exam).parse(rows)), read('audio-index.json'),
  ]);
  const lessons = await Promise.all(source.lessons.map(async (lesson) => {
    const blocks = ['context', 'example', 'strategy'].map((type, offset) => ({ type, text: notes[lesson.key][offset] }));
    const stimuli = await Promise.all(lesson.stimuli.map(async (stimulus, offset) => stimulus.type === 'text'
      ? stimulus : {
        id: stimulus.id,
        ...await audioStimulus(index, `${lesson.key}-${offset + 1}`, stimulus.transcript, stimulus.genre),
      }));
    if (lesson.exercises.length !== 5) throw new Error(`${lesson.key}: expected five baseline exercises`);
    for (const exercise of lesson.exercises) validateExercise(exercise, stimuli, lesson.key);
    return { ...lesson, blocks, stimuli };
  }));
  const grammarPoints = points.map(([lessonKey, level, key, title, explanation, examples, rows], index) => ({
    lessonKey, level, key, title, explanation, examples, questions: choices(rows, explanation, index),
  }));
  const assessments = await Promise.all(exams.map(async ({ unit, key, kind, title, ...details }) => ({
    unit, key, kind, title, sections: await examSections({ key, kind, ...details }, index),
  })));

  const unitCount = course.units.length;
  const sizes = language === 'en' ? [5, 5] : [4, 4, 4];
  const lessonKeys = new Set(lessons.map(({ key }) => key));
  const practicePrompts = new Set([...lessons.flatMap(({ exercises }) => exercises),
    ...grammarPoints.flatMap(({ questions }) => questions)].map(({ prompt }) => prompt));
  const examPrompts = assessments.flatMap(({ sections }) => sections.flatMap(({ questions }) => questions.map(({ prompt }) => prompt)));
  if (lessonKeys.size !== lessons.length || Object.keys(notes).length !== lessons.length ||
      lessons.some(({ unit, key }) => !sizes[unit - 1] || !key.startsWith(language.toUpperCase())) ||
      sizes.some((size, index) => lessons.filter(({ unit }) => unit === index + 1).length !== size) ||
      grammarPoints.some(({ lessonKey }) => !lessonKeys.has(lessonKey)) ||
      new Set(grammarPoints.map(({ key }) => key)).size !== 9 ||
      ['basic', 'intermediate', 'advanced'].some((level) => grammarPoints.filter((point) => point.level === level).length !== 3) ||
      assessments.length !== unitCount + 2 || new Set(assessments.map(({ key }) => key)).size !== assessments.length ||
      assessments.some(({ key, unit }) => !sizes[unit - 1] || !key.startsWith(language)) ||
      new Set(examPrompts).size !== examPrompts.length || examPrompts.some((prompt) => practicePrompts.has(prompt))) {
    throw new Error(`${language}: unexpected curriculum coverage or repeated exam question`);
  }
  return course.units.map((title, index) => {
    const position = index + 1;
    const unitLessons = lessons.filter(({ unit }) => unit === position).sort((a, b) => a.position - b.position);
    const unitExams = assessments.filter(({ unit }) => unit === position);
    if (unitLessons.some((lesson, index) => lesson.position !== index + 1) ||
        unitExams.filter(({ kind }) => kind === 'module_final').length !== 1 ||
        unitExams.filter(({ kind }) => kind === 'periodic').length !== Number(position <= 2)) {
      throw new Error(`${language} module ${position}: missing or misplaced lessons or exams`);
    }
    return {
      language, position, title, courseTitle: course.title, framework: course.framework, sourceHash: sha.parse(source.sourceHash),
      lessons: unitLessons, assessments: unitExams,
      grammar: grammarPoints.filter(({ lessonKey }) => unitLessons.some(({ key }) => key === lessonKey)),
    };
  });
}
