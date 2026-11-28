import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, readMigrations } from '../../scripts/lib/migrations.js';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { hashPassword } from '../../src/modules/auth/auth.helpers.js';

export async function createPilotFixture({ storage, gradingAccounts = false } = {}) {
  const db = new PGlite();
  try {
    await applyMigrations(db, await readMigrations(), (sql) => db.exec(sql));
    const seed = await readFile(new URL('../../seeds/001_reference_data.sql', import.meta.url), 'utf8');
    await db.exec(`BEGIN; ${seed} COMMIT;`);
    async function user(displayName, role, email = null) {
      const { rows: [{ id }] } = await db.query(
        'INSERT INTO learning.learning_users (display_name, email) VALUES ($1, $2) RETURNING id',
        [displayName, email],
      );
      await db.query('INSERT INTO learning.learning_user_roles (user_id, role) VALUES ($1, $2)', [id, role]);
      return id;
    }
    const email = 'pilot@example.test';
    const password = randomBytes(18).toString('hex');
    const authoredBy = await user('Pilot author fixture', 'content_admin');
    const reviewedBy = await user('Pilot reviewer fixture', 'content_admin');
    const learnerId = await user('Pilot learner fixture', 'learner', email);
    const passwordHash = await hashPassword(password);
    const setCredentials = (id) => db.query(
      'INSERT INTO learning.learning_local_credentials (user_id, password_hash, email_verified_at) VALUES ($1, $2, now())',
      [id, passwordHash],
    );
    await setCredentials(learnerId);
    let adminEmail, graderEmail, graderId;
    if (gradingAccounts) {
      adminEmail = 'content-admin@example.test';
      graderEmail = 'grader@example.test';
      graderId = await user('Foundation grader fixture', 'reviewer', graderEmail);
      await db.query('UPDATE learning.learning_users SET email = $2 WHERE id = $1', [authoredBy, adminEmail]);
      await setCredentials(authoredBy);
      await setCredentials(graderId);
    }
    let pending = Promise.resolve();
    async function connect() {
      const previous = pending;
      let release;
      pending = new Promise((resolve) => { release = resolve; });
      await previous;
      return { query: (...args) => db.query(...args), release };
    }
    const pool = {
      connect,
      async query(...args) {
        const client = await connect();
        try {
          return await client.query(...args);
        } finally {
          client.release();
        }
      },
    };
    const config = parseEnv({ NODE_ENV: 'test', RATE_LIMIT_MAX: 1000, JWT_SECRET: randomBytes(32).toString('hex') });
    return {
      db, pool, app: createApp({ config, pool, storage }),
      email, password, authoredBy, reviewedBy, learnerId, adminEmail, graderEmail, graderId,
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}
