// English entries from the Vietnamese Wiktionary (wiktextract JSONL published by kaikki.org).
// Glosses are Vietnamese, so imported senses use locale 'vi' like the IELTS course words.

export const MAX_GLOSS_LENGTH = 1000;
export const MAX_MEANINGS = 100;
const MAX_EXAMPLES_PER_SENSE = 2;
const MAX_EXAMPLES = 20;
const MAX_HEADWORD_LENGTH = 200;

export function parseWiktionaryEnglish(text) {
  const entries = [];
  let rejected = 0;
  let otherLanguages = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { rejected += 1; continue; }
    if (entry.lang_code !== 'en') { otherLanguages += 1; continue; }
    if (typeof entry.word !== 'string' || !entry.word.trim()) { rejected += 1; continue; }
    entries.push(entry);
  }
  return { entries, rejected, otherLanguages };
}

// Same policy as the API search: NFC, single spaces, lower case; typographic apostrophes fold to '.
export function normalizeEnglish(text) {
  return text.normalize('NFC').replace(/[‘’]/g, "'").trim().replace(/\s+/g, ' ').toLowerCase();
}

const clean = (value) => (typeof value === 'string' ? value.normalize('NFC').replace(/\s+/g, ' ').trim() : '');

// One lexeme per spelling (case-insensitive). Senses from every part of speech are merged in file
// order and keep their part of speech; inflection entries ("Số nhiều của child") stay searchable.
export function buildEnglishLexemes(entries) {
  const groups = new Map();
  let skippedSenses = 0;
  for (const entry of entries) {
    const normalizedText = normalizeEnglish(entry.word);
    if (normalizedText.length > MAX_HEADWORD_LENGTH) continue;
    let group = groups.get(normalizedText);
    if (!group) {
      group = { normalizedText, text: clean(entry.word), senses: [], examples: [], pronunciation: null, audioUrl: null };
      groups.set(normalizedText, group);
    }
    // Prefer the lower-case spelling for display ("polish" over "Polish").
    if (group.text !== normalizedText && clean(entry.word) === normalizedText) group.text = normalizedText;
    for (const sound of entry.sounds ?? []) {
      if (!group.pronunciation && clean(sound.ipa)) group.pronunciation = clean(sound.ipa).slice(0, 500);
      if (!group.audioUrl && /^https:\/\/upload\.wikimedia\.org\//.test(sound.mp3_url ?? '')) group.audioUrl = sound.mp3_url;
    }
    for (const sense of entry.senses ?? []) {
      const gloss = clean((sense.glosses ?? []).join(' '));
      if (!gloss || (sense.tags ?? []).some((tag) => tag.startsWith('error'))) { skippedSenses += 1; continue; }
      const clipped = gloss.length > MAX_GLOSS_LENGTH ? `${gloss.slice(0, MAX_GLOSS_LENGTH - 1)}…` : gloss;
      const partOfSpeech = entry.pos ?? null;
      if (group.senses.some((item) => item.gloss === clipped && item.partOfSpeech === partOfSpeech)) continue;
      if (group.senses.length >= MAX_MEANINGS) { skippedSenses += 1; continue; }
      group.senses.push({ gloss: clipped, locale: 'vi', partOfSpeech });
      const senseIndex = group.senses.length;
      for (const example of (sense.examples ?? []).slice(0, MAX_EXAMPLES_PER_SENSE)) {
        const exampleText = clean(example.text);
        if (!exampleText || group.examples.length >= MAX_EXAMPLES) continue;
        const translation = clean(example.translation);
        group.examples.push({ text: exampleText, ...(translation ? { translation } : {}), explanationLocale: 'vi', senseIndex });
      }
    }
  }
  const lexemes = [];
  for (const group of groups.values()) {
    if (!group.senses.length) continue;
    lexemes.push({
      stableKey: `en:${group.normalizedText}`,
      text: group.text,
      normalizedText: group.normalizedText,
      pronunciation: group.pronunciation,
      normalizedPronunciation: null,
      attributes: {
        source: 'vi.wiktionary',
        ...(group.examples.length ? { examples: group.examples } : {}),
        ...(group.audioUrl ? { audioUrl: group.audioUrl, audioSource: 'wikimedia-commons' } : {}),
      },
      senses: group.senses,
    });
  }
  return { lexemes, skippedSenses };
}
