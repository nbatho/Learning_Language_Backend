// CC-CEDICT parsing and import helpers. The importer stays outside the API: rows land in a draft
// content import and become visible only after a reviewer approves that import.

const LINE = /^(\S+) (\S+) \[([^\]]*)\] \/(.*)\/\s*$/;
const SYLLABLE = /^([A-Za-z]+(?::)?[A-Za-z]*)([1-5])$/;
const TONE_MARKS = ['', '\u0304', '\u0301', '\u030C', '\u0300', ''];
// Entries whose every gloss only points at another headword add noise to search results.
const REFERENCE_ONLY = /^(?:(?:old|archaic|ancient|Japanese|Korean|erroneous|non-standard|unofficial|obsolete|Taiwan|dialectal) )*variant of |^see (?:also )?\S+\[[^\]]+\]$|^(?:also written|same as) \S+\[[^\]]+\]$/i;
export const MAX_GLOSS_LENGTH = 1000;
export const MAX_MEANINGS = 100;

export function parseCedict(text) {
  const header = {};
  const entries = [];
  const rejected = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const meta = /^#! (\w+)=(.*)$/.exec(line);
      if (meta) header[meta[1]] = meta[2];
      continue;
    }
    const match = LINE.exec(line);
    if (!match) { rejected.push(index + 1); continue; }
    const [, traditional, simplified, pinyin, glossText] = match;
    const glosses = glossText.split('/').map((gloss) => gloss.trim()).filter(Boolean);
    if (!glosses.length) { rejected.push(index + 1); continue; }
    entries.push({ traditional, simplified, pinyin: pinyin.trim().replace(/\s+/g, ' '), glosses });
  }
  return { header, entries, rejected };
}

function markSyllable(letters, tone) {
  const base = letters.replace(/u:/g, 'ü').replace(/U:/g, 'Ü').replace(/v/g, 'ü').replace(/V/g, 'Ü');
  const mark = TONE_MARKS[tone];
  if (!mark) return base;
  const lower = base.toLowerCase();
  // Standard placement: a/e take the mark, then the o of "ou", otherwise the last vowel.
  let at = lower.search(/[ae]/);
  if (at < 0) at = lower.indexOf('ou');
  if (at < 0) at = Math.max(...[...'iouü'].map((vowel) => lower.lastIndexOf(vowel)));
  if (at < 0) return base;
  return (base.slice(0, at + 1) + mark + base.slice(at + 1)).normalize('NFC');
}

// "xue2 xi2" -> "xuéxí", "Xi1 an1" -> "Xī'ān", "yi1 dian3 r5" -> "yìdiǎnr", "Ka3 er3 · Ma3" -> "Kǎ'ěr·Mǎ".
export function toDisplayPinyin(numbered) {
  let out = '';
  let previousSyllable = false;
  // A few entries run syllables together ("shi2ke4"); split them when the pieces cover the token.
  const tokens = numbered.split(' ').filter(Boolean).flatMap((token) => {
    const pieces = token.match(/[A-Za-z]+:?[A-Za-z]*[1-5]/g);
    return pieces && pieces.length > 1 && pieces.join('') === token ? pieces : [token];
  });
  for (const token of tokens) {
    const syllable = SYLLABLE.exec(token);
    if (token === 'r5' && previousSyllable) { out += 'r'; continue; }
    if (token === '·') { out += '·'; previousSyllable = false; continue; }
    if (token === ',') { out += ', '; previousSyllable = false; continue; }
    if (!syllable) {
      // Latin letters and digits inside a headword (3D打印, 11区) stay separate tokens.
      out += (out && !out.endsWith(' ') && !out.endsWith('·') ? ' ' : '') + token + ' ';
      previousSyllable = false;
      continue;
    }
    const marked = markSyllable(syllable[1], Number(syllable[2]));
    // Capitalised syllables start a new word of a proper noun ("Xue2 xi2 Qiang2 guo2" -> "Xuéxí Qiángguó").
    if (previousSyllable && /^\p{Lu}/u.test(marked)) out += ' ';
    else if (previousSyllable && /^[aoeāáǎàōóǒòēéěè]/iu.test(marked)) out += "'";
    out += marked;
    previousSyllable = true;
  }
  return out.trim();
}

// Search key shared with the API: no tone marks, spaces or apostrophes; ü folds to u.
export function normalizePinyin(display) {
  return display.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function normalizeHeadword(text) {
  return text.normalize('NFC').toLowerCase();
}

// One lexeme per simplified form and reading. Case-only differences (surname Dong1 vs dong1)
// and several traditional forms of one simplified form (發/髮 fa1) are merged into senses.
export function buildLexemes(entries) {
  const groups = new Map();
  let referenceOnly = 0;
  for (const entry of entries) {
    if (entry.glosses.every((gloss) => REFERENCE_ONLY.test(gloss))) { referenceOnly += 1; continue; }
    const reading = entry.pinyin.toLowerCase().replace(/u:/g, 'v').replace(/\s+/g, '');
    const key = `${entry.simplified}|${reading}`;
    let group = groups.get(key);
    if (!group) {
      group = { simplified: entry.simplified, reading, pinyin: entry.pinyin, traditional: [], glosses: [] };
      groups.set(key, group);
    }
    // Prefer the common-noun reading for display when a proper-noun entry came first.
    if (group.pinyin !== entry.pinyin && entry.pinyin === entry.pinyin.toLowerCase()) group.pinyin = entry.pinyin;
    if (!group.traditional.includes(entry.traditional)) group.traditional.push(entry.traditional);
    for (const gloss of entry.glosses) {
      const clipped = gloss.length > MAX_GLOSS_LENGTH ? `${gloss.slice(0, MAX_GLOSS_LENGTH - 1)}…` : gloss;
      if (!group.glosses.includes(clipped) && group.glosses.length < MAX_MEANINGS) group.glosses.push(clipped);
    }
  }
  const readingsPerHeadword = new Map();
  for (const group of groups.values()) {
    readingsPerHeadword.set(group.simplified, (readingsPerHeadword.get(group.simplified) ?? 0) + 1);
  }
  const lexemes = [...groups.values()].map((group) => {
    const pronunciation = toDisplayPinyin(group.pinyin);
    return {
      // Same key shape as the HSK import ("zh:学习"); polyphonic headwords add the numbered reading.
      stableKey: readingsPerHeadword.get(group.simplified) === 1 ? `zh:${group.simplified}` : `zh:${group.simplified}|${group.reading}`,
      text: group.simplified,
      normalizedText: normalizeHeadword(group.simplified),
      pronunciation,
      normalizedPronunciation: normalizePinyin(pronunciation),
      attributes: { source: 'cc-cedict', traditional: group.traditional, cedictPinyin: group.pinyin },
      senses: group.glosses.map((gloss) => ({ gloss, locale: 'en' })),
    };
  });
  return { lexemes, referenceOnly };
}
