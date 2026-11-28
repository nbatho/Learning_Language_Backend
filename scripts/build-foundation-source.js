import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const sourceDir = process.argv[2] ?? new URL('../../Learning_Language_App/data/', import.meta.url);
const target = new URL('../data/curriculum/foundation/', import.meta.url);
for (const language of ['en', 'zh']) {
  const name = `${language}-lessons.json`;
  const path = sourceDir instanceof URL ? new URL(name, sourceDir) : resolve(sourceDir, name);
  const raw = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
  const { languageCode, tables } = JSON.parse(raw);
  if (languageCode !== language) throw new Error(`Bad source language: ${name}`);
  const units = new Map(tables.learning_units.map(({ id, position }) => [id, position]));
  const keys = new Map(tables.learning_exercise_keys.map((key) => [key.exercise_id, key]));
  const lexemes = new Map(tables.learning_lexemes.map((lexeme) => [lexeme.id, lexeme]));
  const baseline = tables.learning_lessons.map((lesson) => {
    const { id, stable_key: key, skill, title, content, position, estimated_minutes: minutes } = lesson;
    return {
      key, skill, title, position, minutes, unit: units.get(lesson.unit_id), objective: content.objective,
      stimuli: (content.stimuli ?? []).map(({ id, type, genre, text, transcript }) =>
        type === 'text' ? { id, type, text } :
          { id, type, genre, transcript: key === 'ZH01' ? '你。好。妈。马。我。' : transcript }),
      lexemes: tables.learning_lesson_lexemes.filter(({ lesson_id }) => lesson_id === id).map(({ lexeme_id }) => {
        const { stable_key, text, normalized_text, pronunciation, normalized_pronunciation, pronunciation_type, attributes } =
          lexemes.get(lexeme_id);
        const meanings = tables.learning_meanings.filter((meaning) => meaning.lexeme_id === lexeme_id)
          .map(({ locale, sense_index, gloss, part_of_speech }) => ({ locale, sense_index, gloss, part_of_speech }));
        return { stable_key, text, normalized_text, pronunciation, normalized_pronunciation, pronunciation_type, attributes, meanings };
      }),
      exercises: tables.learning_exercises.filter((exercise) => exercise.lesson_id === id)
        .map(({ id, stimulus_id, type, skill, difficulty, prompt, options, guidance, estimated_minutes }) => {
          const answer = keys.get(id);
          return {
            stimulus_id, type, skill, difficulty, prompt, options, guidance, estimated_minutes,
            ...(answer ? { key: {
              grading: answer.grading, explanation: answer.explanation, normalization_policy: answer.normalization_policy,
            } } : {}),
          };
        }),
    };
  });
  const sourceHash = createHash('sha256').update(raw).digest('hex');
  // One lesson per line makes it possible to review regenerated snapshots by lesson.
  const rows = baseline.map((lesson) => `    ${JSON.stringify(lesson)}`).join(',\n');
  await writeFile(new URL(`${language}-source.json`, target),
    `{\n  "sourceHash": "${sourceHash}",\n  "lessons": [\n${rows}\n  ]\n}\n`);
}
