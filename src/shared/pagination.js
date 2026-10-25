import { validationError } from './errors/app-error.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uuidCursor(cursor) {
  if (cursor === undefined) return null;
  if (!UUID.test(cursor)) throw validationError('Cursor must be a valid UUID.');
  return cursor.toLowerCase();
}

export function toPage(rows, limit) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items.at(-1).id : null };
}
