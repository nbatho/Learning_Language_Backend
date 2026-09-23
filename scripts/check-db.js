import { checkDatabase, closeDatabase } from '../src/database/pool.js';

try {
  await checkDatabase();
  console.log('Database connection OK.');
} catch {
  console.error('Database connection failed. Check DATABASE_URL, network access and the TLS CA configuration.');
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
