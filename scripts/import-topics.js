import { runDictionaryImport } from './lib/dictionary-import.js';
import { TOPIC_LANGUAGES, insertTopics, parseTopicDraft } from './lib/topic-import.js';

// Usage: npm run db:import:topics -- --inspect | --dry-run data/topics/vocabulary-topics.draft.json | --apply <file>
// Run after db:import:cedict and db:import:wiktionary-en: topics only link words that already exist.
await runDictionaryImport({
  script: 'import-topics.js',
  manifestKey: 'vocabulary-topics',
  authorName: 'Vocabulary topics import (unreviewed)',
  languageCode: TOPIC_LANGUAGES,
  pronunciationType: null,
  lockKey: 33,
  load(text) {
    const draft = parseTopicDraft(text);
    return {
      sourceReferences: [
        { kind: 'topic_draft', method: draft.method ?? null, generatedAt: draft.generatedAt ?? null, verification: 'pending_content_review' },
        ...(draft.sources ?? []).map((source) => ({ kind: 'external_dataset', ...source, sourceSha256: source.sha256, sha256: undefined })),
      ],
      report: { topicsInDraft: draft.topics.length, languages: TOPIC_LANGUAGES },
      insert: (client, importId) => insertTopics(client, { importId, draft }),
    };
  },
});
