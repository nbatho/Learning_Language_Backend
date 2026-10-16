import { writeFile } from 'node:fs/promises';
import { getPool, closeDatabase } from '../src/database/pool.js';

// Read-only. Writes the next batch of Chinese lexemes that still lack Vietnamese senses, one
// { id, text, pinyin, en } per line. Add a "vi" array (one Vietnamese sense per English sense, CC-CEDICT
// references such as 隻|只[zhi1] kept verbatim) and import the result with db:import:cedict-vi.
// Usage: npm run translate:cedict-vi:export -- <batch-name> [limit=2000]
// Order: words in topics first, then shorter headwords, then headwords with more senses (usually common words).
const [batch, limit = '2000'] = process.argv.slice(2);
if (!/^[a-z0-9-]+$/.test(batch ?? '') || !(Number(limit) > 0)) {
  console.error('Usage: npm run translate:cedict-vi:export -- <batch-name> [limit]');
  process.exit(2);
}
try {
  const { rows } = await getPool().query(`SELECT l.stable_key AS id, l.text, l.pronunciation AS pinyin,
      array_agg(m.gloss ORDER BY m.sense_index) AS en
    FROM learning.learning_lexemes l
    JOIN learning.learning_content_imports i ON i.id = l.import_id AND i.manifest_key = 'cc-cedict-zh'
    JOIN learning.learning_meanings m ON m.lexeme_id = l.id AND m.locale = 'en'
    WHERE l.language_code = 'zh'
      AND NOT EXISTS (SELECT 1 FROM learning.learning_meanings v WHERE v.lexeme_id = l.id AND v.locale = 'vi')
    GROUP BY l.id
    ORDER BY EXISTS (SELECT 1 FROM learning.learning_topic_lexemes tl WHERE tl.lexeme_id = l.id) DESC,
      char_length(l.text), count(*) DESC, l.stable_key
    LIMIT $1`, [Number(limit)]);
  const out = `data/translations/cedict-vi/todo-${batch}.jsonl`;
  await writeFile(out, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  console.log(JSON.stringify({ out, lexemes: rows.length, senses: rows.reduce((count, row) => count + row.en.length, 0) }));
} finally {
  await closeDatabase();
}
