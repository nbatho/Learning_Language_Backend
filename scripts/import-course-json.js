import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closeDatabase } from '../src/database/pool.js';
import { readMigrations } from './lib/migrations.js';

const mode = process.argv[2];
if (!['--inspect', '--dry-run', '--apply'].includes(mode)) {
  console.error('Usage: node scripts/import-course-json.js --inspect|--dry-run|--apply');
  process.exit(2);
}

const dataDir = resolve(fileURLToPath(new URL('../../Learning_Language_App/data/', import.meta.url)));
const reportPath = fileURLToPath(new URL('../../Learning_Language_App/docs/bao-cao-phan-tich-thiet-ke-he-thong.html', import.meta.url));
const tableOrder = [
  'learning_curriculum_versions', 'learning_courses', 'learning_units',
  'learning_lessons', 'learning_lexemes', 'learning_meanings',
  'learning_lesson_lexemes', 'learning_exercises', 'learning_exercise_keys',
];
const jsonColumns = new Set(['source_references', 'validation_report', 'feature_flags', 'content', 'attributes', 'options', 'guidance', 'grading', 'normalization_policy']);

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

async function insert(client, table, row) {
  const columns = Object.keys(row);
  const values = columns.map(key => jsonColumns.has(key) ? JSON.stringify(row[key]) : row[key]);
  await client.query(`INSERT INTO learning.${table} (${columns.join(',')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')})`, values);
}

async function readDataset(name, language, reportHash) {
  const dataset = JSON.parse(await readFile(resolve(dataDir, name), 'utf8'));
  if (dataset.status !== 'draft' || dataset.languageCode !== language || dataset.dbSchema !== 'learning') {
    throw new Error(`${name}: expected draft learning.${language} dataset`);
  }
  if (dataset.tables.learning_curriculum_versions[0].source_hash !== reportHash) {
    throw new Error(`${name}: local report hash differs from generated content`);
  }
  const hash = createHash('sha256').update(canonical(dataset.tables)).digest('hex');
  if (hash !== dataset.contentImport.manifest_hash) throw new Error(`${name}: manifest hash mismatch`);
  if (dataset.contentImport.status !== 'draft' || dataset.contentImport.reviewed_by !== null) {
    throw new Error(`${name}: import must remain unreviewed draft`);
  }
  for (const table of tableOrder) {
    if (!Array.isArray(dataset.tables[table])) throw new Error(`${name}: missing ${table}`);
  }
  return dataset;
}

async function inspect(client) {
  const schema = await client.query(`SELECT current_database() AS database,
      (SELECT count(*)::int FROM pg_tables WHERE schemaname='learning' AND tablename LIKE 'learning_%') AS business_tables,
      (SELECT count(*)::int FROM learning.schema_migrations) AS migration_count,
      (SELECT count(*)::int FROM learning.learning_courses) AS courses,
      (SELECT count(*)::int FROM learning.learning_lessons) AS lessons`);
  const languages = await client.query('SELECT code FROM learning.learning_languages ORDER BY code');
  const existing = await client.query(`SELECT c.slug, c.status, c.language_code,
      (SELECT count(*)::int FROM learning.learning_lessons l WHERE l.course_id=c.id) AS lessons,
      (SELECT count(*)::int FROM learning.learning_lessons l WHERE l.course_id=c.id AND l.status='draft') AS draft_lessons,
      (SELECT count(*)::int FROM learning.learning_exercises e WHERE e.course_id=c.id) AS exercises
      FROM learning.learning_courses c WHERE c.slug IN ($1,$2) ORDER BY c.slug`,
      ['hsk3-foundation-draft', 'ielts-academic-foundation-draft']);
  const imports = await client.query(`SELECT manifest_key,status,reviewed_by IS NULL AS unreviewed
      FROM learning.learning_content_imports WHERE manifest_key IN ($1,$2) ORDER BY manifest_key`,
      ['hsk3-foundation-draft', 'ielts-academic-foundation-draft']);
  console.log(JSON.stringify({target:schema.rows[0], languages:languages.rows.map(row => row.code),
    existingCourses:existing.rows, contentImports:imports.rows}, null, 2));
}

let client;
let transactionOpen = false;
try {
  client = await getPool().connect();
  if (mode === '--inspect') {
    await inspect(client);
  } else {
    const reportHash = createHash('sha256').update(await readFile(reportPath)).digest('hex');
    const datasets = [await readDataset('zh-lessons.json', 'zh', reportHash),
                      await readDataset('en-lessons.json', 'en', reportHash)];
    const migrations = await readMigrations();
    const applied = await client.query('SELECT name, checksum FROM learning.schema_migrations ORDER BY name');
    if (migrations.length !== 7 || applied.rows.length !== migrations.length ||
        applied.rows.some((row, i) => row.name !== migrations[i].name || row.checksum !== migrations[i].checksum)) {
      throw new Error('Target database migration checksums do not match the seven repository migrations');
    }
    const languages = await client.query('SELECT code FROM learning.learning_languages WHERE code IN ($1,$2)', ['zh','en']);
    if (languages.rows.length !== 2) throw new Error('Target database does not have both zh and en reference languages');
    await client.query('BEGIN');
    transactionOpen = true;
    await client.query('SELECT pg_advisory_xact_lock(16092026, 30)');
    const result = [];
    let authorId = null;
    for (const dataset of datasets) {
      const importRow = dataset.contentImport;
      const existing = await client.query('SELECT id, manifest_hash, status FROM learning.learning_content_imports WHERE manifest_key=$1', [importRow.manifest_key]);
      if (existing.rows.length > 1) throw new Error(`Multiple existing imports for ${importRow.manifest_key}`);
      if (existing.rows.length) {
        const row = existing.rows[0];
        if (row.id !== importRow.id || row.manifest_hash !== importRow.manifest_hash || row.status !== 'draft') {
          throw new Error(`Conflicting import for ${importRow.manifest_key}; no data was changed`);
        }
        for (const table of tableOrder) {
          const rows = dataset.tables[table];
          const ids = rows.map(item => item.id ?? item.exercise_id);
          if (ids.length && ['learning_curriculum_versions','learning_courses','learning_units','learning_lessons','learning_lexemes','learning_meanings','learning_exercises','learning_exercise_keys'].includes(table)) {
            const key = table === 'learning_exercise_keys' ? 'exercise_id' : 'id';
            const count = await client.query(`SELECT count(*)::int AS n FROM learning.${table} WHERE ${key} = ANY($1::uuid[])`, [ids]);
            if (count.rows[0].n !== rows.length) throw new Error(`Incomplete existing ${table} for ${importRow.manifest_key}`);
          }
        }
        result.push({language:dataset.languageCode, action:'already_present', lessons:dataset.tables.learning_lessons.length});
        continue;
      }
      const slug = dataset.tables.learning_courses[0].slug;
      const courseConflict = await client.query('SELECT id FROM learning.learning_courses WHERE slug=$1', [slug]);
      if (courseConflict.rows.length) throw new Error(`Course slug ${slug} exists without matching import`);
      if (!authorId) {
        authorId = (await client.query(`INSERT INTO learning.learning_users(display_name,status)
          VALUES ($1,'suspended') RETURNING id`, ['AI draft content import (unreviewed)'])).rows[0].id;
      }
      await insert(client, 'learning_content_imports', {...importRow, authored_by:authorId});
      for (const table of tableOrder) {
        for (const row of dataset.tables[table]) await insert(client, table, row);
      }
      result.push({language:dataset.languageCode, action:'inserted_draft', lessons:dataset.tables.learning_lessons.length,
        exercises:dataset.tables.learning_exercises.length, lexemes:dataset.tables.learning_lexemes.length});
    }
    if (mode === '--apply') {
      await client.query('COMMIT');
      transactionOpen = false;
      console.log(JSON.stringify({mode:'applied',result},null,2));
    } else {
      await client.query('ROLLBACK');
      transactionOpen = false;
      console.log(JSON.stringify({mode:'dry_run_rolled_back',result},null,2));
    }
  }
} catch (error) {
  if (transactionOpen) await client.query('ROLLBACK').catch(() => {});
  console.error(`Content import failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  client?.release();
  await closeDatabase();
}
