import { getPool } from '../../database/pool.js';
import { AppError } from '../../shared/errors/app-error.js';
// Read drawing guides from the database; catalog imports are handled by the seed script.
// Accept the transaction client from a service when several writes must be atomic.
// Add explicit columns and parameterized SQL ($1, $2, ...); never interpolate user input.
export function createRepository(db = getPool()) {
  return {
    async listStrokeGuides(params = {}) {
      const { rows } = await db.query(`SELECT code FROM learning.learning_languages WHERE code = $1 AND enabled`, ['zh']);
      if (!rows.length) return undefined;
      const { afterNumber = 0, limit = 20 } = params;
      return (await db.query(`SELECT guide_id AS "guideId", language_code AS "languageCode",
        radical_number AS "radicalNumber", character, symbol, stroke_count AS "strokeCount", variants
        FROM learning.learning_radical_guides WHERE language_code = $1 AND radical_number > $2
        ORDER BY radical_number LIMIT $3`, ['zh', afterNumber, limit])).rows;
    },

    async getStrokeGuide(params = {}) {
      const { rows } = await db.query(`SELECT code FROM learning.learning_languages WHERE code = $1 AND enabled`, ['zh']);
      if (!rows.length) return undefined;
      const guides = (await db.query(`SELECT guide_id AS "guideId", language_code AS "languageCode",
        radical_number AS "radicalNumber", character, symbol, stroke_count AS "strokeCount", variants,
        guidance, coordinate_system AS "coordinateSystem", strokes
        FROM learning.learning_radical_guides WHERE language_code = $1
          AND (character = $2 OR symbol = $2 OR variants ? $2)
        ORDER BY radical_number`, ['zh', params.character])).rows;
      const base = guides.find((guide) => guide.character === params.character || guide.symbol === params.character);
      if (base) return base;
      const matches = guides.filter((guide) => guide.variants.includes(params.character));
      // Shared forms such as 阝 need the base form 邑 or 阜 to identify the correct radical.
      return matches.length === 1 ? matches[0] : undefined;
    },

    async evaluateHandwriting(params = {}) {
      throw new AppError(405, 'HANDWRITING_GUIDANCE_ONLY', 'This module only provides Chinese radical guides.');
    },
  };
}
