import { checkDatabase, closeDatabase } from '../src/database/pool.js';

try {
  await checkDatabase();
  console.log('Database connection OK.');
} catch (error) {
  // A short error code helps diagnose TLS/network failures without exposing credentials.
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code)
    ? ` (${error.code})`
    : '';
  console.error(`Database connection failed${code}. Check DATABASE_URL or all five DB_* connection fields, network access and TLS CA configuration.`);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
