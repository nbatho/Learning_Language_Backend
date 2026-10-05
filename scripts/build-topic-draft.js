import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { buildLexemes, parseCedict } from './lib/cedict.js';
import { buildEnglishLexemes, parseWiktionaryEnglish } from './lib/wiktionary-en.js';
import { TOPICS } from './lib/topic-taxonomy.js';

// Builds a reviewable topic draft from the same files used by db:import:cedict / db:import:wiktionary-en.
// Usage: node scripts/build-topic-draft.js <cedict.txt[.gz]> <viwiktionary-en.jsonl[.gz]> <wordfreq-zh.json> [out.json]
// wordfreq-zh.json maps simplified words to Zipf frequency (wordfreq 3.x, data CC BY-SA 4.0), exported with:
//   python -c "import wordfreq,json,math; d=wordfreq.get_frequency_dict('zh'); json.dump({w:round(math.log10(f*1e9),2)
//     for w,f in sorted(d.items(),key=lambda x:-x[1])[:150000]}, open('wordfreq-zh.json','w',encoding='utf-8'), ensure_ascii=False)"
const [cedictFile, wiktionaryFile, zhFrequencyFile, out = 'data/topics/vocabulary-topics.draft.json'] = process.argv.slice(2);
if (!cedictFile || !wiktionaryFile || !zhFrequencyFile) {
  console.error('Usage: node scripts/build-topic-draft.js <cedict.txt[.gz]> <viwiktionary-en.jsonl[.gz]> <wordfreq-zh.json> [out.json]');
  process.exit(2);
}
const read = async (file) => {
  const raw = await readFile(file);
  return (file.endsWith('.gz') ? gunzipSync(raw) : raw).toString('utf8');
};
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const MAX_ZH_PER_KEYWORD = 2;
// Zipf 3 is roughly once per million words; rarer words are not beginner topic material.
const MIN_ZH_ZIPF = 3;
// A second word for the same keyword must be nearly as common as the first (妈妈 and 母亲, not 妈妈 and 娘).
const MAX_ZIPF_GAP = 1;
// Entries a beginner should not meet first: literary/dialect/old senses, bound forms, names, variants.
const ZH_EXCLUDED_SENSE = /^\((?:literary|old|archaic|dialect|slang|Tw|Cantonese|classical|bound form|Buddhism|onom\.|honorific|euphemism|derog\.|Internet slang|coll\. Tw)/i;
// Senses that say nothing about the word's meaning. CC-CEDICT merges "surname Ma" into 马, so these senses
// are dropped individually instead of rejecting the whole entry.
const ZH_NON_SENSE = /^(?:surname|(?:old |archaic )?variant of|abbr\. for|erhua|used in|classifier)/i;
// Days and months are capitalised in CC-CEDICT glosses and pinyin ("Monday", "March"); other keywords must
// not match capitalised senses, so "march" (walk) never pairs with 三月 and "may" never with 可.
const CAPITALISED = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'january', 'february',
  'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']);

// "to" senses only pair with keywords that are verbs too, so noun keywords never pick 承受 (to bear) or 浇水 (to water).
const VERB_KEYWORDS = new Set(['drink', 'study', 'learn', 'buy', 'sell', 'pay', 'cook', 'retire', 'recycle', 'love', 'hate', 'hope',
  'fear', 'vote', 'import', 'export', 'download', 'dance', 'trade', 'travel', 'work', 'test', 'exercise', 'rain', 'snow', 'cost']);

// "to learn; a book (sth)" -> [{ text: "learn", verb: true }, { text: "book", verb: false }], keeping the case.
function glossCandidates(gloss) {
  return gloss.replace(/\([^)]*\)/g, ' ').split(/[;,]/)
    .map((part) => part.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .map((part) => ({ text: part.replace(/^(?:to|a|an|the) /i, '').trim(), verb: /^to /i.test(part) }))
    .filter((candidate) => candidate.text);
}

function chineseMatches(lexemes, zipf) {
  const byKeyword = new Map();
  const add = (keyword, match) => {
    const list = byKeyword.get(keyword) ?? [];
    list.push(match);
    byKeyword.set(keyword, list);
  };
  for (const lexeme of lexemes) {
    const frequency = zipf[lexeme.text] ?? 0;
    if (!/^[一-鿿]{1,4}$/.test(lexeme.text) || frequency < MIN_ZH_ZIPF) continue;
    const glosses = lexeme.senses.map((sense) => sense.gloss).filter((gloss) => !ZH_NON_SENSE.test(gloss));
    if (!glosses.length || ZH_EXCLUDED_SENSE.test(glosses[0])) continue;
    const properNoun = /^\p{Lu}/u.test(lexeme.pronunciation);
    // Only the first two senses count as the word's primary meaning.
    glosses.slice(0, 2).forEach((gloss, senseIndex) => {
      if (ZH_EXCLUDED_SENSE.test(gloss)) return;
      glossCandidates(gloss).slice(0, 3).forEach(({ text: candidate, verb }, candidateIndex) => {
        const capitalised = /^\p{Lu}/u.test(candidate);
        const lower = candidate.toLowerCase();
        const words = lower.split(' ');
        // Exact gloss, or a head noun with one modifier ("paternal grandfather" -> grandfather).
        const keys = [[lower, 0]];
        if (words.length === 2) keys.push([words[1], 2]);
        for (const [keyword, modifierPenalty] of keys) {
          if (CAPITALISED.has(keyword) ? !capitalised : (capitalised || properNoun)) continue;
          if (verb && !VERB_KEYWORDS.has(keyword)) continue;
          const score = senseIndex * 3 + candidateIndex + modifierPenalty + Math.max(0, lexeme.text.length - 2) - frequency;
          add(keyword, { lexeme, score, frequency, gloss: glosses[0] });
        }
      });
    });
  }
  return byKeyword;
}

const [cedictText, wiktionaryText, zhFrequencyText] = await Promise.all([read(cedictFile), read(wiktionaryFile), read(zhFrequencyFile)]);
const cedict = parseCedict(cedictText);
const { lexemes: zhLexemes } = buildLexemes(cedict.entries);
const { lexemes: enLexemes } = buildEnglishLexemes(parseWiktionaryEnglish(wiktionaryText).entries);
const zipf = JSON.parse(zhFrequencyText);
const zhByKeyword = chineseMatches(zhLexemes, zipf);
const enByText = new Map(enLexemes.map((lexeme) => [lexeme.normalizedText, lexeme]));
const zhByText = new Map();
for (const lexeme of zhLexemes) zhByText.set(lexeme.text, [...(zhByText.get(lexeme.text) ?? []), lexeme]);
const unknownOverrides = [];

const topics = TOPICS.map(({ slug, title, keywords, zhExclude = [], zhOverride = {} }) => {
  const zh = [];
  const en = [];
  const missing = { zh: [], en: [] };
  const pushZh = (lexeme, gloss, keyword, frequency) => {
    if (zh.some((word) => word.stableKey === lexeme.stableKey)) return;
    zh.push({ text: lexeme.text, pronunciation: lexeme.pronunciation, stableKey: lexeme.stableKey, gloss, keyword, zipf: frequency });
  };
  for (const keyword of keywords) {
    const english = enByText.get(keyword);
    if (english) en.push({ text: english.text, stableKey: english.stableKey, gloss: english.senses[0].gloss, keyword });
    else missing.en.push(keyword);
    if (zhOverride[keyword]) {
      for (const text of zhOverride[keyword]) {
        // A polyphonic override uses the reading with real senses (万 wàn, not mò "used in 万俟").
        const realSenses = (item) => item.senses.filter((sense) => !ZH_NON_SENSE.test(sense.gloss)).length;
        const lexeme = (zhByText.get(text) ?? []).toSorted((a, b) => realSenses(b) - realSenses(a))[0];
        if (lexeme) pushZh(lexeme, lexeme.senses[0].gloss, keyword, zipf[text] ?? null);
        else unknownOverrides.push(`${slug}/${keyword}: ${text}`);
      }
      continue;
    }
    const candidates = (zhByKeyword.get(keyword) ?? []).filter((item) => !zhExclude.includes(item.lexeme.text)).sort((a, b) => a.score - b.score || b.frequency - a.frequency);
    const unique = candidates.filter((item, index) => candidates.findIndex((other) => other.lexeme === item.lexeme) === index);
    const picked = unique.filter((item) => item.frequency >= unique[0].frequency - MAX_ZIPF_GAP).slice(0, MAX_ZH_PER_KEYWORD);
    if (!picked.length) missing.zh.push(keyword);
    for (const { lexeme, gloss, frequency } of picked) pushZh(lexeme, gloss, keyword, frequency);
  }
  return { slug, title, zh, en, missing };
});

const draft = {
  status: 'draft',
  generatedAt: new Date().toISOString(),
  method: 'English keyword taxonomy (scripts/lib/topic-taxonomy.js): en matches headwords; zh matches the primary English gloss '
    + `of CC-CEDICT entries with wordfreq Zipf >= ${MIN_ZH_ZIPF}, ranked by match quality and frequency.`,
  sources: [
    { name: 'CC-CEDICT', version: cedict.header.date ?? null, sha256: sha256(cedictText), license: 'CC BY-SA 4.0' },
    { name: 'Wiktionary tiếng Việt (English entries, kaikki.org)', sha256: sha256(wiktionaryText), license: 'CC BY-SA 4.0 / GFDL' },
    { name: 'wordfreq 3.x (zh)', sha256: sha256(zhFrequencyText), license: 'CC BY-SA 4.0 (data)', url: 'https://github.com/rspeer/wordfreq' },
  ],
  topics,
};
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(draft, null, 2)}\n`);
console.table(topics.map((topic) => ({ slug: topic.slug, title: topic.title, zh: topic.zh.length, en: topic.en.length,
  missingZh: topic.missing.zh.length, missingEn: topic.missing.en.length })));
if (unknownOverrides.length) console.warn(`Override words not in CC-CEDICT: ${unknownOverrides.join('; ')}`);
console.log(`Draft written: ${out}`);
