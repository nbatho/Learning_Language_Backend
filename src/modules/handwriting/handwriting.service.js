import { AppError } from '../../shared/errors/app-error.js';
import { createRepository } from './handwriting.repository.js';

// Hướng dẫn 214 bộ thủ tiếng Trung; học liệu đọc, không lưu hoặc chấm chữ viết.
// Keep HTTP req/res out of this layer. Coordinate repositories and transactions here.
// Liệt kê bộ thủ theo thứ tự Khang Hy, chỉ dành cho zh.
export async function listStrokeGuides({ user, input } = {}) {
  requireChinese(input.query.languageCode);
  const { cursor, limit = 20 } = input.query;
  if (cursor && (!/^[1-9]\d{0,2}$/.test(cursor) || Number(cursor) > 214)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Cursor must be a radical number from 1 to 214.');
  }
  const rows = await createRepository().listStrokeGuides({ afterNumber: Number(cursor ?? 0), limit: limit + 1 });
  if (!rows) throw new AppError(404, 'LANGUAGE_NOT_AVAILABLE', 'Chinese learning material is not available.');
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? String(items.at(-1).radicalNumber) : null };
}

// Lấy các bước vẽ: thứ tự nét, điểm bắt đầu, đường đi và điểm kết thúc của dạng gốc.
export async function getStrokeGuide({ user, input } = {}) {
  requireChinese(input.query?.languageCode ?? 'zh');
  const character = input.params.character.normalize('NFC');
  if ([...character].length !== 1) throw new AppError(422, 'VALIDATION_ERROR', 'Use one radical character.');
  const guide = await createRepository().getStrokeGuide({ character });
  if (!guide) throw new AppError(404, 'RADICAL_GUIDE_NOT_FOUND', 'Radical guide was not found. Use a base form or an unambiguous variant.');
  return guide;
}

// Giữ hàm ban đầu cho cấu trúc module; không đăng ký endpoint chấm chữ viết.
export async function evaluateHandwriting({ user, input } = {}) {
  throw new AppError(405, 'HANDWRITING_GUIDANCE_ONLY', 'This module only provides Chinese radical guides.');
}

function requireChinese(languageCode) {
  if (languageCode !== 'zh') throw new AppError(422, 'VALIDATION_ERROR', 'Radical guides are only available for languageCode=zh.');
}
