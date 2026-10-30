import { forbidden, notFound } from '../../shared/errors/app-error.js';
import { toPage, uuidCursor } from '../../shared/pagination.js';
import { getProfile } from '../users/users.service.js';
import * as repository from './grammar.repository.js';

export async function listGrammarPoints({ input } = {}) {
  const { languageCode, level, limit = 20, cursor } = input.query;
  await requireGrammar(languageCode);
  const rows = await repository.listGrammarPoints({
    languageCode,
    level,
    cursor: uuidCursor(cursor),
    limit: limit + 1,
  });
  return toPage(rows, limit);
}

export async function getGrammarPoint({ input } = {}) {
  return findGrammarPoint(input.params.grammarPointId);
}

export async function listGrammarExercises({ user, input } = {}) {
  const point = await findGrammarPoint(input.params.grammarPointId);
  const { explanationLocale } = await getProfile({ user });
  const exercises = await repository.listGrammarExercises({ userId: user.id, grammarPointId: point.id });
  return exercises.map((exercise) => exerciseResponse(exercise, explanationLocale));
}

export async function listIncorrectGrammarExercises({ user, input } = {}) {
  const { languageCode, limit = 20, cursor } = input.query;
  await requireGrammar(languageCode);
  const { explanationLocale } = await getProfile({ user });
  const rows = await repository.listIncorrectGrammarExercises({
    userId: user.id,
    languageCode,
    cursor: uuidCursor(cursor),
    limit: limit + 1,
  });
  return toPage(
    rows.map((exercise) => exerciseResponse(exercise, explanationLocale)),
    limit,
  );
}

async function requireGrammar(languageCode) {
  if (!(await repository.isGrammarEnabled({ languageCode }))) {
    throw forbidden('Grammar is not enabled for this language.');
  }
}

async function findGrammarPoint(grammarPointId) {
  const point = await repository.getGrammarPoint({ grammarPointId });
  if (!point) throw notFound('Grammar point was not found.');
  return point;
}

function exerciseResponse(exercise, locale) {
  const response = {
    id: exercise.id,
    lessonId: exercise.lessonId,
    type: ['ordering', 'multiple_choice'].includes(exercise.type) ? exercise.type : 'other',
    skill: exercise.skill,
    prompt: exercise.prompt,
    options: exercise.options.map(({ id, text, pinyin }) => ({
      id,
      text,
      ...(typeof pinyin === 'string' ? { pinyin } : {}),
    })),
  };
  const guidance = exercise.guidance[locale] ?? exercise.guidance.vi ?? exercise.guidance.en ?? exercise.guidance.zh;
  if (typeof guidance === 'string' && guidance.length) response.guidance = guidance;
  return response;
}
