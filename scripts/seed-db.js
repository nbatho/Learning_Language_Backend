import { readFile } from 'node:fs/promises';
import { getPool, closeDatabase } from '../src/database/pool.js';
import { withTransaction } from '../src/database/transaction.js';

if (process.argv.length !== 3 || process.argv[2] !== '--apply') {
  console.error('Use npm run db:seed -- --apply to insert reference configuration into the configured database.');
  process.exitCode = 1;
} else {
  try {
    const sql = await readFile(new URL('../seeds/001_reference_data.sql', import.meta.url), 'utf8');
    await withTransaction((client) => client.query(sql), getPool());
    console.log('Reference configuration seeded.');
  } catch (error) {
    console.error(`Seed failed (${error.code ?? 'configuration_error'}). No seed data was committed.`);
    process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}
