// Loads the reviewed topic draft (data/topics/*.json from scripts/build-topic-draft.js) into
// learning_topics / learning_topic_lexemes. Topics point at lexemes that already exist; no word is created.
import { normalizeHeadword } from './cedict.js';
import { normalizeEnglish } from './wiktionary-en.js';

export const TOPIC_LANGUAGES = ['zh', 'en'];
const NORMALIZE = { zh: normalizeHeadword, en: normalizeEnglish };
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function parseTopicDraft(text) {
  const draft = JSON.parse(text);
  if (!Array.isArray(draft.topics) || !draft.topics.length) throw new Error('Topic draft has no topics');
  const slugs = new Set();
  for (const topic of draft.topics) {
    if (!SLUG.test(topic.slug ?? '') || slugs.has(topic.slug)) throw new Error(`Invalid or duplicate topic slug: ${topic.slug}`);
    slugs.add(topic.slug);
    if (typeof topic.title !== 'string' || !topic.title.trim() || topic.title.length > 200) throw new Error(`Invalid title for ${topic.slug}`);
    for (const languageCode of TOPIC_LANGUAGES) {
      const words = topic[languageCode];
      if (!Array.isArray(words) || words.some((word) => typeof word?.text !== 'string' || !word.text.trim())) {
        throw new Error(`Topic ${topic.slug} needs a ${languageCode} word list with text`);
      }
    }
  }
  return draft;
}

// Words resolve by stable key first, then by normalized text when exactly one lexeme matches (course words
// such as HSK 学习 keep their own lexeme). Unresolved words are reported, not invented.
export async function insertTopics(client, { importId, draft }) {
  let topics = 0;
  let links = 0;
  const unresolved = [];
  const emptyTopics = [];
  for (const languageCode of TOPIC_LANGUAGES) {
    const normalize = NORMALIZE[languageCode];
    const words = draft.topics.flatMap((topic) => topic[languageCode]);
    const { rows } = await client.query(`SELECT id, stable_key, normalized_text FROM learning.learning_lexemes
      WHERE language_code = $1 AND (stable_key = ANY($2::text[]) OR normalized_text = ANY($3::text[]))`,
    [languageCode, [...new Set(words.map((word) => word.stableKey).filter(Boolean))], [...new Set(words.map((word) => normalize(word.text)))]]);
    const byKey = new Map(rows.map((row) => [row.stable_key, row.id]));
    const byText = new Map();
    for (const row of rows) byText.set(row.normalized_text, [...(byText.get(row.normalized_text) ?? []), row.id]);
    const { rows: taken } = await client.query('SELECT slug FROM learning.learning_topics WHERE language_code = $1 AND slug = ANY($2::text[])',
      [languageCode, draft.topics.map((topic) => topic.slug)]);
    if (taken.length) throw new Error(`Topic slugs already exist for ${languageCode}: ${taken.map((row) => row.slug).join(', ')}`);

    for (const topic of draft.topics) {
      const ids = [];
      for (const word of topic[languageCode]) {
        const sameText = byText.get(normalize(word.text)) ?? [];
        const id = byKey.get(word.stableKey) ?? (sameText.length === 1 ? sameText[0] : undefined);
        if (!id) unresolved.push(`${languageCode}/${topic.slug}: ${word.text}`);
        else if (!ids.includes(id)) ids.push(id);
      }
      if (!ids.length) { emptyTopics.push(`${languageCode}/${topic.slug}`); continue; }
      // Visibility is gated by approving the import; the topic row itself is ready to serve.
      const { rows: [row] } = await client.query(`INSERT INTO learning.learning_topics (language_code, slug, title, status, import_id)
        VALUES ($1, $2, $3, 'published', $4) RETURNING id`, [languageCode, topic.slug, topic.title.trim(), importId]);
      await client.query(`INSERT INTO learning.learning_topic_lexemes (topic_id, lexeme_id, language_code, position)
        SELECT $1, lexeme_id, $2, position::int FROM unnest($3::uuid[]) WITH ORDINALITY AS t(lexeme_id, position)`,
      [row.id, languageCode, ids]);
      topics += 1;
      links += ids.length;
    }
  }
  return { topics, links, unresolvedWords: unresolved.length, unresolved: unresolved.slice(0, 50), emptyTopics };
}
