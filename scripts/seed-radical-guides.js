import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { getPool, closeDatabase } from '../src/database/pool.js';
import { seedRadicalGuides } from './lib/radical-guides.js';
import sources from '../data/handwriting/sources.json' with { type: 'json' };

if (process.argv.length !== 3 || process.argv[2] !== '--apply') {
  console.error('Use npm run db:seed:radicals -- --apply to import the 214 Chinese drawing guides.');
  process.exitCode = 1;
} else {
  try {
    const bytes = await readFile(new URL('../data/handwriting/radical-guides.json', import.meta.url));
    if (createHash('sha256').update(bytes).digest('hex') !== sources.catalogSha256) {
      throw new Error('Catalog checksum does not match sources.json.');
    }
    const count = await seedRadicalGuides(getPool(), JSON.parse(bytes.toString('utf8')));
    console.log(`Imported ${count} Chinese radical guides. Repeating this command updates the same rows.`);
  } catch (error) {
    console.error(`Radical import failed (${error.code ?? 'validation_or_configuration_error'}). No radical data was committed.`);
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
