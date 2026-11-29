import {
  array,
  get,
  integer,
  language,
  locale,
  nullable,
  object,
  optional,
  page,
  pageFields,
  pagination,
  post,
  ref,
  str,
  uuid,
  values,
} from '../../shared/contract.js';
import { OCR_MAX_ENCODED_LENGTH, OCR_MAX_REGIONS, OCR_MAX_TEXT_LENGTH } from '../../integrations/ocr-client.js';

const meaning = object({
  senseIndex: integer(1),
  locale,
  partOfSpeech: nullable(str(40)),
  gloss: str(1000),
  examples: optional(array(str(2000))),
});

export const schemas = {
  Lexeme: object({
    id: uuid,
    languageCode: language,
    text: str(500),
    pronunciation: nullable(str(500)),
    pronunciationType: nullable(values('pinyin', 'ipa')),
    traditional: array(str(100), 20),
    meanings: array(meaning),
    audioUrl: nullable(str(2048)),
  }),
  Topic: object({ id: uuid, languageCode: language, title: str(200) }),
};

export const routes = [
  post('/ocr', 'scanImage', 'Nhận dạng chữ trong ảnh', {
    body: object({ languageCode: language, courseId: optional(uuid), image: str(OCR_MAX_ENCODED_LENGTH) }),
    data: object({
      text: { type: 'string', maxLength: OCR_MAX_TEXT_LENGTH },
      regions: array(object({ text: str(1000) }), OCR_MAX_REGIONS),
    }),
  }),
  get('/search', 'searchLexemes', 'Tra từ', {
    query: object({ languageCode: language, q: str(200), ...pageFields }),
    data: page(ref('Lexeme')),
  }),
  get('/topics', 'listTopics', 'Danh sách chủ đề', {
    query: object({ languageCode: language }),
    data: array(ref('Topic')),
  }),
  get('/topics/:topicId/lexemes', 'listTopicLexemes', 'Từ trong chủ đề', {
    query: pagination,
    data: page(ref('Lexeme')),
  }),
  get('/lessons/:lessonId/lexemes', 'listLessonLexemes', 'Từ trong bài học', { data: array(ref('Lexeme')) }),
  get('/:lexemeId', 'getLexeme', 'Chi tiết từ', { data: ref('Lexeme') }),
];
