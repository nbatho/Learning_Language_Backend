import { getPool, closeDatabase } from '../src/database/pool.js';
import { readMigrations, applyMigrations } from './lib/migrations.js';

const args = process.argv.slice(2);
if (args.length !== 1 || !['--list', '--apply'].includes(args[0])) {
  console.error('Use npm run db:migrations to list files, or npm run db:migrate -- --apply to apply to the configured database.');
  process.exitCode = 1;
} else {
  let client;
  try {
    const migrations = await readMigrations();
    if (args[0] === '--list') {
      for (const migration of migrations) console.log(`${migration.name} ${migration.checksum}`);
      console.log('Local files only. No database connection was made.');
    } else {
      client = await getPool().connect();
      const applied = await applyMigrations(client, migrations);
      console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
    }
  } catch (error) {
    // SQL errors can include personal data or credentials; expose only SQLSTATE,
    // or the migration file name for history checks.
    const where = error.migration ? `: ${error.migration}` : '';
    console.error(`Migration failed (${error.code ?? 'configuration_or_history_error'}${where}). No pending migration was committed.`);
    process.exitCode = 1;
  } finally {
    client?.release();
    await closeDatabase();
  }
}
