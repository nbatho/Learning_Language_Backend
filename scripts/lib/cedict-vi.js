// Vietnamese senses for CC-CEDICT lexemes. Translations are reviewed files (data/translations/cedict-vi/*.jsonl)
// with one { id: stableKey, text, pinyin, en: [...], vi: [...] } per line; vi[i] translates en[i]. They land in
// learning_meanings with their own draft import and become visible only after a reviewer approves it.
import { MAX_GLOSS_LENGTH, toDisplayPinyin } from './cedict.js';

// CC-CEDICT cross-references: 頭|头[tou2], 角[jiao3], or a bare reading such as "Taiwan pr. [fa3]".
const REFERENCE = /(?:\p{Script=Han}+\|)?\p{Script=Han}+\[[^\]]+\]|\[[A-Za-z:]+[1-5](?: [A-Za-z:]+[1-5])*\]/gu;
const ASCII_TEXT = /^[\x20-\x7E]+$/;

export function parseJsonl(text, label = 'file') {
  return text.split(/\r?\n/).filter((line) => line.trim()).map((line, index) => {
    try { return JSON.parse(line); } catch { throw new Error(`${label} line ${index + 1} is not JSON`); }
  });
}

// Errors block the import. Warnings are for reviewers: an unchanged ASCII sense is usually a loanword or an
// abbreviation ("video"), but may be a missed translation.
export function validateEntries(entries) {
  const seen = new Set();
  const errors = [];
  const warnings = [];
  for (const [line, entry] of entries.entries()) {
    const id = entry?.id;
    if (typeof id !== 'string' || !id.startsWith('zh:')) { errors.push(`line ${line + 1}: missing zh stable key`); continue; }
    if (seen.has(id)) { errors.push(`${id}: listed twice`); continue; }
    seen.add(id);
    const { en, vi } = entry;
    if (!Array.isArray(en) || !Array.isArray(vi) || !en.length || en.length !== vi.length) {
      errors.push(`${id}: expected one Vietnamese sense per English sense (${en?.length} en, ${vi?.length} vi)`);
      continue;
    }
    vi.forEach((gloss, index) => {
      const at = `${id}#${index + 1}`;
      if (typeof gloss !== 'string' || !gloss.trim()) { errors.push(`${at}: empty sense`); return; }
      if (gloss.length > MAX_GLOSS_LENGTH) { errors.push(`${at}: sense longer than ${MAX_GLOSS_LENGTH}`); return; }
      const missing = (en[index].match(REFERENCE) ?? []).filter((reference) => !gloss.includes(reference));
      if (missing.length) errors.push(`${at}: lost reference ${missing.join(', ')}`);
      if (gloss === en[index] && ASCII_TEXT.test(gloss) && /[a-z]{3}/i.test(gloss)) warnings.push(`${at}: unchanged "${gloss}"`);
    });
  }
  return { errors, warnings };
}

// "lượng từ: 隻|只[zhi1], 條|条[tiao2]" -> "lượng từ: 只 (zhī), 条 (tiáo)"; "[fa3]" -> "fǎ".
export function formatReferences(gloss) {
  return gloss.replace(REFERENCE, (reference) => {
    const open = reference.indexOf('[');
    const reading = toDisplayPinyin(reference.slice(open + 1, -1));
    if (!open) return reading;
    return `${reference.slice(0, open).split('|').at(-1)} (${reading})`;
  });
}

// Adds Vietnamese senses next to the English ones. Every entry must still match the English senses stored in
// the database, so vi[i] lands on the sense it translates. Lexemes that already have Vietnamese senses
// (reviewed course words) are skipped; unknown stable keys are reported, never created.
export async function insertVietnameseSenses(client, { importId, entries, batchSize = 2000 }) {
  const { rows } = await client.query(`SELECT l.id, l.stable_key,
      coalesce(array_agg(m.gloss ORDER BY m.sense_index) FILTER (WHERE m.locale = 'en'), '{}') AS en,
      bool_or(m.locale = 'vi') AS has_vi
    FROM learning.learning_lexemes l LEFT JOIN learning.learning_meanings m ON m.lexeme_id = l.id
    WHERE l.language_code = 'zh' AND l.stable_key = ANY($1::text[])
    GROUP BY l.id`, [entries.map((entry) => entry.id)]);
  const byKey = new Map(rows.map((row) => [row.stable_key, row]));
  const unresolved = entries.filter((entry) => !byKey.has(entry.id)).map((entry) => entry.id);
  const stale = entries.filter((entry) => byKey.has(entry.id)
    && JSON.stringify(byKey.get(entry.id).en) !== JSON.stringify(entry.en)).map((entry) => entry.id);
  if (stale.length) throw new Error(`English senses changed since translation for ${stale.length} lexemes: ${stale.slice(0, 10).join(', ')}`);
  const fresh = entries.filter((entry) => byKey.has(entry.id) && !byKey.get(entry.id).has_vi);
  let meanings = 0;
  for (let start = 0; start < fresh.length; start += batchSize) {
    const senses = fresh.slice(start, start + batchSize)
      .flatMap((entry) => entry.vi.map((gloss, index) => [byKey.get(entry.id).id, index + 1, formatReferences(gloss.trim())]));
    await client.query(`INSERT INTO learning.learning_meanings (lexeme_id, locale, sense_index, gloss, import_id)
      SELECT lexeme_id, 'vi', sense_index, gloss, $4 FROM unnest($1::uuid[], $2::int[], $3::text[]) AS t(lexeme_id, sense_index, gloss)`,
    [senses.map((s) => s[0]), senses.map((s) => s[1]), senses.map((s) => s[2]), importId]);
    meanings += senses.length;
  }
  return { insertedLexemes: fresh.length, skippedExistingVietnamese: entries.length - fresh.length - unresolved.length,
    meanings, unresolvedLexemes: unresolved.length, unresolved: unresolved.slice(0, 50) };
}
