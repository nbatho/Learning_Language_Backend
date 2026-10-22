import { z } from 'zod';
import { dataSchemas } from '../../src/routes/contracts.js';
import { withTransaction } from '../../src/database/transaction.js';

const guideSchema = z.fromJSONSchema(dataSchemas.RadicalGuide);

// Validate the whole catalog before opening a transaction; import all 214 together.
export async function seedRadicalGuides(pool, guides) {
  if (!Array.isArray(guides) || guides.length !== 214) throw new Error('Expected all 214 radicals.');
  for (const field of ['guideId', 'character', 'symbol']) {
    if (new Set(guides.map((guide) => guide[field])).size !== 214) throw new Error(`Duplicate ${field}.`);
  }
  for (const [index, guide] of guides.entries()) {
    guideSchema.parse(guide);
    if (guide.radicalNumber !== index + 1 || [...guide.character].length !== 1
      || guide.symbol.codePointAt(0) !== 0x2f00 + index || [...guide.symbol].length !== 1
      || guide.strokeCount !== guide.strokes.length) throw new Error('Invalid radical identity or stroke count.');
    for (const [strokeIndex, stroke] of guide.strokes.entries()) {
      const nextOrder = strokeIndex + 1 < guide.strokeCount ? strokeIndex + 2 : null;
      if (stroke.order !== strokeIndex + 1 || stroke.nextOrder !== nextOrder
        || JSON.stringify(stroke.startPoint) !== JSON.stringify(stroke.median[0])
        || JSON.stringify(stroke.endPoint) !== JSON.stringify(stroke.median.at(-1))) {
        throw new Error('Invalid drawing step order or endpoints.');
      }
    }
  }
  return withTransaction(async (client) => {
    const result = await client.query(`
      INSERT INTO learning.learning_radical_guides
        (guide_id, language_code, radical_number, character, symbol, stroke_count,
         variants, guidance, coordinate_system, strokes)
      SELECT (guide->>'guideId')::uuid, guide->>'languageCode', (guide->>'radicalNumber')::smallint,
        guide->>'character', guide->>'symbol', (guide->>'strokeCount')::smallint,
        guide->'variants', guide->'guidance', guide->'coordinateSystem', guide->'strokes'
      FROM jsonb_array_elements($1::jsonb) AS catalog(guide)
      ON CONFLICT (radical_number) DO UPDATE SET
        guide_id = EXCLUDED.guide_id, language_code = EXCLUDED.language_code,
        character = EXCLUDED.character, symbol = EXCLUDED.symbol, stroke_count = EXCLUDED.stroke_count,
        variants = EXCLUDED.variants, guidance = EXCLUDED.guidance,
        coordinate_system = EXCLUDED.coordinate_system, strokes = EXCLUDED.strokes
      RETURNING radical_number`, [JSON.stringify(guides)]);
    return result.rows.length;
  }, pool);
}
