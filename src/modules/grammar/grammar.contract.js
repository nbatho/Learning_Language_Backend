import { array, get, language, object, optional, page, pageFields, ref, str, uuid } from '../../shared/contract.js';

export const schemas = {
  GrammarPoint: object({
    id: uuid,
    languageCode: language,
    title: str(200),
    level: str(40),
    explanation: str(10000),
    examples: array(str(2000)),
  }),
};

export const routes = [
  get('/incorrect-exercises', 'listIncorrectGrammarExercises', 'Câu ngữ pháp cần luyện lại', {
    query: object({ languageCode: language, ...pageFields }),
    data: page(ref('Exercise')),
  }),
  get('/', 'listGrammarPoints', 'Danh sách điểm ngữ pháp', {
    query: object({ languageCode: language, level: optional(str(40)), ...pageFields }),
    data: page(ref('GrammarPoint')),
  }),
  get('/:grammarPointId/exercises', 'listGrammarExercises', 'Bài tập theo điểm ngữ pháp', {
    data: array(ref('Exercise')),
  }),
  get('/:grammarPointId', 'getGrammarPoint', 'Chi tiết điểm ngữ pháp', { data: ref('GrammarPoint') }),
];
