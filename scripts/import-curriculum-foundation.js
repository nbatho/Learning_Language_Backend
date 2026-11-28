import pg from 'pg';
import { z } from 'zod';
import { parseEnv } from '../src/config/env.js';
import { buildPoolOptions } from '../src/database/pool.js';
import { readFoundation } from './lib/foundation-data.js';
import { importFoundationModule } from './lib/foundation-import.js';
import { readMigrations } from './lib/migrations.js';

const settings = z.object({
  FOUNDATION_DATABASE_URL: z.url(),
  FOUNDATION_DATABASE_NAME: z.string().min(1),
  FOUNDATION_DB_SSL: z.enum(['true', 'false']).default('true'),
  FOUNDATION_DB_SSL_CA_PATH: z.string().default(''),
  FOUNDATION_AUTHOR_ID: z.uuid(),
  FOUNDATION_REVIEWER_ID: z.uuid().optional(),
  FOUNDATION_TEST_LEARNER_ID: z.uuid().optional(),
});

async function verifyDatabase(client, databaseName) {
  const database = (await client.query('SELECT current_database() AS name')).rows[0].name;
  if (database !== databaseName) throw new Error('Connected database differs from FOUNDATION_DATABASE_NAME');
  const expected = await readMigrations();
  const { rows } = await client.query('SELECT name, checksum FROM learning.schema_migrations ORDER BY name');
  if (rows.length !== expected.length ||
      rows.some(({ name, checksum }, index) => name !== expected[index].name || checksum !== expected[index].checksum)) {
    throw new Error('Target database migrations differ from the repository');
  }
}

async function run(mode, language, position) {
  if (mode === '--validate' && !language && !position) {
    const modules = (await Promise.all(['en', 'zh'].map(readFoundation))).flat();
    console.table(modules.map((batch) => ({
      language: batch.language, module: batch.position, lessons: batch.lessons.length,
      grammarPoints: batch.grammar.length, assessments: batch.assessments.length,
    })));
    return;
  }
  if (!['--dry-run', '--apply'].includes(mode) || !language || !/^[1-3]$/.test(position ?? '')) {
    throw new Error('Use --validate or --dry-run|--apply en|zh <module-number>');
  }
  const batch = (await readFoundation(language)).find((module) => module.position === Number(position));
  if (!batch) throw new Error('Unknown language/module combination');
  const parsed = settings.safeParse(process.env);
  if (!parsed.success) throw new Error(`Check configuration: ${parsed.error.issues.map(({ path }) => path.join('.')).join(', ')}`);
  const options = parsed.data;
  const config = parseEnv({
    DATABASE_URL: options.FOUNDATION_DATABASE_URL,
    DB_SSL: options.FOUNDATION_DB_SSL,
    DB_SSL_CA_PATH: options.FOUNDATION_DB_SSL_CA_PATH,
  });
  const pool = new pg.Pool(buildPoolOptions(config));
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await verifyDatabase(client, options.FOUNDATION_DATABASE_NAME);
      const result = await importFoundationModule(client, batch, {
        authoredBy: options.FOUNDATION_AUTHOR_ID,
        reviewedBy: options.FOUNDATION_REVIEWER_ID,
        learnerId: options.FOUNDATION_TEST_LEARNER_ID,
      });
      await client.query(mode === '--apply' ? 'COMMIT' : 'ROLLBACK');
      console.log(JSON.stringify({ mode, ...result }));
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
  await run(...process.argv.slice(2));
} catch (error) {
  console.error(`Curriculum foundation import failed: ${error.code ?? error.message}`);
  process.exitCode = 1;
}
