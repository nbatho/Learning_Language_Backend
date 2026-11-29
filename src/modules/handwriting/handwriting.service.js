import { readFileSync } from 'node:fs';
import { AppError, notFound, validationError } from '../../shared/errors/app-error.js';
import * as repository from './handwriting.repository.js';

const { defaultCharacter, commonRadicals, characters } = JSON.parse(
  readFileSync(new URL('./study-content.json', import.meta.url), 'utf8'),
);

export async function getStudyContent({ input }) {
  requireChinese(input.query.languageCode);
  if (!(await repository.chineseEnabled())) throw notFound('Chinese learning material is not available.');
  return { defaultCharacter, commonRadicals, characters };
}

// Hướng dẫn 214 bộ thủ tiếng Trung; học liệu đọc, không lưu hoặc chấm chữ viết.
// Liệt kê bộ thủ theo thứ tự Khang Hy, chỉ dành cho zh.
export async function listStrokeGuides({ user, input } = {}) {
  requireChinese(input.query.languageCode);
  const { cursor, limit = 20 } = input.query;
  if (cursor && (!/^[1-9]\d{0,2}$/.test(cursor) || Number(cursor) > 214)) {
    throw validationError('Cursor must be a radical number from 1 to 214.');
  }
  const rows = await repository.listStrokeGuides({ afterNumber: Number(cursor ?? 0), limit: limit + 1 });
  if (!rows) throw notFound('Chinese learning material is not available.');
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? String(items.at(-1).radicalNumber) : null };
}

// Lấy các bước vẽ: thứ tự nét, điểm bắt đầu, đường đi và điểm kết thúc của dạng gốc.
export async function getStrokeGuide({ user, input } = {}) {
  requireChinese(input.query?.languageCode ?? 'zh');
  const character = input.params.character.normalize('NFC');
  if ([...character].length !== 1) throw validationError('Use one radical character.');
  const guide = await repository.getStrokeGuide({ character });
  if (!guide) throw notFound('Radical guide was not found. Use a base form or an unambiguous variant.');
  return guide;
}

// Giữ hàm ban đầu cho cấu trúc module; không đăng ký endpoint chấm chữ viết.
export async function evaluateHandwriting({ user, input } = {}) {
  throw new AppError(405, 'This module only provides Chinese radical guides.');
}

function requireChinese(languageCode) {
  if (languageCode !== 'zh') throw validationError('Radical guides are only available for languageCode=zh.');
}
