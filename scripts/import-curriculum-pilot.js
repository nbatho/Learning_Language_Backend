import pg from 'pg';
import { z } from 'zod';
import { parseEnv } from '../src/config/env.js';
import { buildPoolOptions } from '../src/database/pool.js';
import { importPilots, readPilots } from './lib/curriculum-pilot.js';
import { readMigrations } from './lib/migrations.js';

const settings = z.object({
  PILOT_DATABASE_URL: z.url(),
  PILOT_DATABASE_NAME: z.string().min(1),
  PILOT_DB_SSL: z.enum(['true', 'false']).default('true'),
  PILOT_DB_SSL_CA_PATH: z.string().default(''),
  PILOT_AUTHOR_ID: z.uuid(),
  PILOT_REVIEWER_ID: z.uuid().optional(),
  PILOT_LEARNER_ID: z.uuid().optional(),
});

async function run(mode) {
  if (mode === '--validate') {
    const data = await readPilots();
    console.log(JSON.stringify(data.map(({ language, practice, assessment }) => ({
      language, practice: practice.length, examItems: assessment.sections.reduce((sum, section) => sum + section.questions.length, 0),
    }))));
    return;
  }
  if (!['--dry-run', '--apply'].includes(mode)) throw new Error('Use --validate, --dry-run or --apply');
  const result = settings.safeParse(process.env);
  if (!result.success) throw new Error(`Check configuration: ${result.error.issues.map(({ path }) => path.join('.')).join(', ')}`);
  const options = result.data;
  const config = parseEnv({
    DATABASE_URL: options.PILOT_DATABASE_URL, DB_SSL: options.PILOT_DB_SSL, DB_SSL_CA_PATH: options.PILOT_DB_SSL_CA_PATH,
  });
  const pool = new pg.Pool(buildPoolOptions(config));
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const database = (await client.query('SELECT current_database() AS name')).rows[0].name;
      if (database !== options.PILOT_DATABASE_NAME) throw new Error('Connected database differs from PILOT_DATABASE_NAME');
      const expected = await readMigrations();
      const { rows } = await client.query('SELECT name, checksum FROM learning.schema_migrations ORDER BY name');
      if (rows.length !== expected.length ||
          rows.some(({ name, checksum }, index) => name !== expected[index].name || checksum !== expected[index].checksum)) {
        throw new Error('Staging database migrations differ from the repository');
      }
      const imported = await importPilots(client, {
        authoredBy: options.PILOT_AUTHOR_ID, reviewedBy: options.PILOT_REVIEWER_ID, learnerId: options.PILOT_LEARNER_ID,
      });
      await client.query(mode === '--apply' ? 'COMMIT' : 'ROLLBACK');
      console.log(JSON.stringify({ mode, imported }, null, 2));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

try {
  await run(process.argv[2]);
} catch (error) {
  console.error(`Pilot import failed: ${error.code ?? error.message}`);
  process.exitCode = 1;
}
