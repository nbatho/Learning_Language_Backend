import {
  array,
  get,
  integer,
  nullable,
  number,
  object,
  optional,
  page,
  pageFields,
  ref,
  str,
  uuid,
  values,
} from '../../shared/contract.js';

const zh = values('zh');
const radicalFields = {
  guideId: uuid,
  languageCode: zh,
  radicalNumber: integer(1, 214),
  character: str(10),
  symbol: str(10),
  strokeCount: integer(1, 30),
  variants: array(str(10), 20),
};
const drawingPoint = { type: 'array', items: number(-1024, 2048), minItems: 2, maxItems: 2 };
const stroke = object({
  order: integer(1, 30),
  nextOrder: nullable(integer(1, 30)),
  instruction: str(1000),
  startPoint: drawingPoint,
  endPoint: drawingPoint,
  path: str(5000),
  median: { ...array(drawingPoint, 500), minItems: 2 },
});

export const schemas = {
  RadicalSummary: object(radicalFields),
  RadicalGuide: object({
    ...radicalFields,
    guidance: array(str(1000), 10),
    coordinateSystem: object({ viewBox: str(100), transform: str(100) }),
    strokes: array(stroke, 30),
  }),
};

export const routes = [
  get('/guides', 'listStrokeGuides', 'Danh sách 214 bộ thủ tiếng Trung', {
    query: object({ languageCode: zh, ...pageFields }),
    data: page(ref('RadicalSummary')),
  }),
  get('/guides/:character', 'getStrokeGuide', 'Hướng dẫn bộ thủ và chữ liên quan', {
    query: object({ languageCode: optional(zh) }),
    data: ref('RadicalGuide'),
  }),
];
