import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

export async function readMigrations(directory = new URL('../../migrations/', import.meta.url)) {
  const names = (await readdir(directory)).filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort();
  if (new Set(names.map((name) => name.slice(0, 3))).size !== names.length) {
    throw new Error('Duplicate migration number.');
  }
  return Promise.all(names.map(async (name) => {
    // A Windows CRLF checkout and a Linux LF checkout must have the same checksum.
    const sql = (await readFile(new URL(name, directory), 'utf8')).replaceAll('\r\n', '\n');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
}

// One dedicated SQL client, transaction and transaction-scoped advisory lock.
// exec supports pg.query and PGlite.exec (multi-statement SQL).
export async function applyMigrations(client, migrations, exec = (sql) => client.query(sql)) {
  await client.query('BEGIN');
  try {
    await client.query("SELECT pg_advisory_xact_lock(16092026, 2)");
    await exec(`CREATE SCHEMA IF NOT EXISTS learning;
      REVOKE ALL ON SCHEMA learning FROM PUBLIC;
      CREATE TABLE IF NOT EXISTS learning.schema_migrations (
        name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
      );`);
    const { rows } = await client.query('SELECT name, checksum FROM learning.schema_migrations ORDER BY name');
    const files = new Map(migrations.map((migration) => [migration.name, migration]));
    for (const row of rows) {
      if (files.get(row.name)?.checksum !== row.checksum) {
        const reason = files.has(row.name) ? 'applied_migration_changed' : 'applied_migration_missing';
        throw Object.assign(new Error(`Applied migration is missing or changed: ${row.name}`), {
          code: reason,
          migration: row.name,
        });
      }
    }
    const applied = new Set(rows.map((row) => row.name));
    const lastApplied = rows.at(-1)?.name;
    const pending = migrations.filter((migration) => !applied.has(migration.name));
    const outOfOrder = pending.find((migration) => lastApplied && migration.name < lastApplied);
    if (outOfOrder) {
      throw Object.assign(new Error('Refusing an out-of-order migration.'), {
        code: 'out_of_order_migration',
        migration: outOfOrder.name,
      });
    }
    for (const migration of pending) {
      await exec(migration.sql);
      await client.query('INSERT INTO learning.schema_migrations(name, checksum) VALUES ($1, $2)', [migration.name, migration.checksum]);
    }
    await client.query('COMMIT');
    return pending.map((migration) => migration.name);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
