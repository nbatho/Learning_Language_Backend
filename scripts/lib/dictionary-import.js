// Shared runner for bulk dictionary imports. Rows land in one draft content import and become
// visible through the API only after a reviewer approves that import.
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { getPool, closeDatabase } from '../../src/database/pool.js';
import { readMigrations } from './migrations.js';

// Inserts lexemes with their senses. Headwords that already exist in the language (for example
// course words with reviewed Vietnamese senses) are skipped so SRS keeps one card per word.
// Each lexeme: { stableKey, text, normalizedText, pronunciation, normalizedPronunciation, attributes,
//   senses: [{ gloss, locale, partOfSpeech? }] }.
export async function insertLexemes(client, { importId, languageCode, pronunciationType, lexemes, batchSize = 2000 }) {
  const { rows } = await client.query('SELECT normalized_text, stable_key FROM learning.learning_lexemes WHERE language_code = $1', [languageCode]);
  const existingText = new Set(rows.map((row) => row.normalized_text));
  const existingKeys = new Set(rows.map((row) => row.stable_key));
  const fresh = lexemes.filter((lexeme) => !existingText.has(lexeme.normalizedText));
  const conflict = fresh.find((lexeme) => existingKeys.has(lexeme.stableKey));
  if (conflict) throw new Error(`Stable key ${conflict.stableKey} already belongs to another lexeme`);
  let meanings = 0;
  for (let start = 0; start < fresh.length; start += batchSize) {
    const batch = fresh.slice(start, start + batchSize).map((lexeme) => ({ ...lexeme, id: randomUUID() }));
    await client.query(`INSERT INTO learning.learning_lexemes (id, language_code, stable_key, text, normalized_text,
        pronunciation, normalized_pronunciation, pronunciation_type, attributes, import_id)
      SELECT id, $9, stable_key, text, normalized_text, pronunciation, normalized_pronunciation,
        CASE WHEN pronunciation IS NULL THEN NULL ELSE $10 END, attributes::jsonb, $7::uuid
      FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $8::text[])
        AS t(id, stable_key, text, normalized_text, pronunciation, normalized_pronunciation, attributes)`,
    [batch.map((l) => l.id), batch.map((l) => l.stableKey), batch.map((l) => l.text), batch.map((l) => l.normalizedText),
      batch.map((l) => l.pronunciation ?? null), batch.map((l) => l.normalizedPronunciation ?? null), importId,
      batch.map((l) => JSON.stringify(l.attributes)), languageCode, pronunciationType]);
    const senses = batch.flatMap((lexeme) => lexeme.senses.map((sense, index) => [lexeme.id, sense.locale, index + 1, sense.gloss, sense.partOfSpeech ?? null]));
    await client.query(`INSERT INTO learning.learning_meanings (lexeme_id, locale, sense_index, gloss, part_of_speech)
      SELECT * FROM unnest($1::uuid[], $2::text[], $3::int[], $4::text[], $5::text[])`,
    [senses.map((s) => s[0]), senses.map((s) => s[1]), senses.map((s) => s[2]), senses.map((s) => s[3]), senses.map((s) => s[4])]);
    meanings += senses.length;
  }
  return { inserted: fresh.length, skippedExisting: lexemes.length - fresh.length, meanings };
}

async function inspect(client, { manifestKey, languageCodes }) {
  const { rows: imports } = await client.query(`SELECT i.manifest_key, i.status, i.created_at,
      (SELECT count(*)::int FROM learning.learning_lexemes l WHERE l.import_id = i.id) AS lexemes,
      (SELECT count(*)::int FROM learning.learning_topics t WHERE t.import_id = i.id) AS topics,
      (SELECT count(*)::int FROM learning.learning_meanings m WHERE m.import_id = i.id) AS meanings
    FROM learning.learning_content_imports i WHERE i.manifest_key = $1 ORDER BY i.created_at`, [manifestKey]);
  const { rows: [totals] } = await client.query(`SELECT
      (SELECT count(*)::int FROM learning.learning_lexemes WHERE language_code = ANY($1::text[])) AS language_lexemes,
      pg_size_pretty(pg_database_size(current_database())) AS database_size`, [languageCodes]);
  console.log(JSON.stringify({ imports, ...totals }, null, 2));
}

// CLI: --inspect | --dry-run <file[.gz]> | --apply <file[.gz]>. load(text) returns
// { lexemes, sourceReferences, report } or throws when the file is not the expected dataset. Imports that
// are not lexemes (topics) return insert(client, importId) instead of lexemes; languageCode may be a list.
export async function runDictionaryImport({ script, manifestKey, authorName, languageCode, pronunciationType, lockKey, load }) {
  const languageCodes = [].concat(languageCode);
  const [mode, file] = process.argv.slice(2);
  if (!['--inspect', '--dry-run', '--apply'].includes(mode) || (mode !== '--inspect' && !file)) {
    console.error(`Usage: node scripts/${script} --inspect | --dry-run <file[.gz]> | --apply <file[.gz]>`);
    process.exitCode = 2;
    return;
  }
  let client;
  let transactionOpen = false;
  try {
    client = await getPool().connect();
    if (mode === '--inspect') {
      await inspect(client, { manifestKey, languageCodes });
      return;
    }
    const raw = await readFile(file);
    const text = (file.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
    const manifestHash = createHash('sha256').update(text).digest('hex');
    const { lexemes, sourceReferences, report, insert } = load(text);
    const counts = lexemes ? { lexemes: lexemes.length } : {};

    const migrations = await readMigrations();
    const { rows: applied } = await client.query('SELECT name, checksum FROM learning.schema_migrations ORDER BY name');
    if (applied.length !== migrations.length || applied.some((row, i) => row.name !== migrations[i].name || row.checksum !== migrations[i].checksum)) {
      throw new Error('Target database migrations do not match the repository migrations');
    }
    const { rows: languages } = await client.query('SELECT code FROM learning.learning_languages WHERE code = ANY($1::text[])', [languageCodes]);
    if (languages.length !== languageCodes.length) {
      throw new Error(`Target database lacks reference languages ${languageCodes.join(', ')}; run db:seed first`);
    }

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query('SELECT pg_advisory_xact_lock(16092026, $1)', [lockKey]);
    const { rows: existing } = await client.query('SELECT manifest_hash, status FROM learning.learning_content_imports WHERE manifest_key = $1', [manifestKey]);
    if (existing.some((row) => row.manifest_hash === manifestHash)) throw new Error('This file was already imported; no data was changed');
    if (existing.length) {
      // Replacing reviewed senses needs a version/review flow; do not stack a second copy of the dictionary.
      throw new Error(`An earlier ${manifestKey} import exists (${existing.map((row) => row.status).join(', ')}); update flow is not implemented`);
    }
    const { rows: [author] } = await client.query(`INSERT INTO learning.learning_users (display_name, status)
      VALUES ($1, 'suspended') RETURNING id`, [authorName]);
    const { rows: [contentImport] } = await client.query(`INSERT INTO learning.learning_content_imports
        (manifest_key, manifest_hash, source_references, authored_by, status, validation_report)
      VALUES ($1, $2, $3::jsonb, $4, 'draft', $5::jsonb) RETURNING id`,
    [manifestKey, manifestHash, JSON.stringify(sourceReferences.map((source) => ({ ...source, sha256: manifestHash }))), author.id,
      JSON.stringify({ publicationBlocked: true, ...report, ...counts })]);
    const result = insert
      ? await insert(client, contentImport.id)
      : await insertLexemes(client, { importId: contentImport.id, languageCode, pronunciationType, lexemes });
    await client.query('UPDATE learning.learning_content_imports SET validation_report = validation_report || $2::jsonb WHERE id = $1',
      [contentImport.id, JSON.stringify(insert ? result
        : { insertedLexemes: result.inserted, skippedExistingHeadwords: result.skippedExisting, meanings: result.meanings })]);
    const summary = { importId: contentImport.id, status: 'draft', ...report, ...counts, ...result };
    await client.query(mode === '--apply' ? 'COMMIT' : 'ROLLBACK');
    transactionOpen = false;
    console.log(JSON.stringify({ mode: mode === '--apply' ? 'applied' : 'dry_run_rolled_back', ...summary }, null, 2));
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK').catch(() => {});
    console.error(`${manifestKey} import failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    client?.release();
    await closeDatabase();
  }
}
