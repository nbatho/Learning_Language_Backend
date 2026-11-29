import { getPool } from '../../database/pool.js';
import { AppError } from '../../shared/errors/app-error.js';

// Read drawing guides from the database; catalog imports are handled by the seed script.
// Every function takes `db` last: the transaction client from a service, or the shared pool by default.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.

const SUMMARY_COLUMNS = `guide_id AS "guideId", language_code AS "languageCode",
  radical_number AS "radicalNumber", character, symbol, stroke_count AS "strokeCount", variants`;

// Undefined when Chinese is disabled.
export async function listStrokeGuides(params = {}, db = getPool()) {
  if (!(await chineseEnabled(db))) return undefined;
  const { afterNumber = 0, limit = 20 } = params;
  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLUMNS}
    FROM learning.learning_radical_guides WHERE language_code = $1 AND radical_number > $2
    ORDER BY radical_number LIMIT $3`,
    ['zh', afterNumber, limit],
  );
  return rows;
}

// Finds a radical by its character, symbol or a variant that belongs to exactly one radical.
export async function getStrokeGuide(params = {}, db = getPool()) {
  if (!(await chineseEnabled(db))) return undefined;
  const { rows: guides } = await db.query(
    `SELECT ${SUMMARY_COLUMNS},
    guidance, coordinate_system AS "coordinateSystem", strokes
    FROM learning.learning_radical_guides WHERE language_code = $1
      AND (character = $2 OR symbol = $2 OR variants ? $2)
    ORDER BY radical_number`,
    ['zh', params.character],
  );
  const base = guides.find((guide) => guide.character === params.character || guide.symbol === params.character);
  if (base) return base;
  const matches = guides.filter((guide) => guide.variants.includes(params.character));
  // Shared forms such as 阝 need the base form 邑 or 阜 to identify the correct radical.
  return matches.length === 1 ? matches[0] : undefined;
}

export async function evaluateHandwriting() {
  throw new AppError(405, 'This module only provides Chinese radical guides.');
}

export async function chineseEnabled(db = getPool()) {
  const { rows } = await db.query('SELECT code FROM learning.learning_languages WHERE code = $1 AND enabled', ['zh']);
  return rows.length > 0;
}
