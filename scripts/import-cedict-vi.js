import { basename } from 'node:path';
import { runDictionaryImport } from './lib/dictionary-import.js';
import { insertVietnameseSenses, parseJsonl, validateEntries } from './lib/cedict-vi.js';

// Usage: npm run db:import:cedict-vi -- --inspect | --dry-run | --apply data/translations/cedict-vi/vi-<batch>.jsonl
// Each batch file is its own import (vi-topics.jsonl -> cc-cedict-vi-topics) so batches are reviewed separately.
// Run after db:import:cedict and migration 010.
const file = process.argv[3];
const batch = file ? basename(file).replace(/\.jsonl(\.gz)?$/, '').replace(/^vi-/, '') : 'topics';

await runDictionaryImport({
  script: 'import-cedict-vi.js',
  manifestKey: `cc-cedict-vi-${batch}`,
  authorName: `CC-CEDICT Vietnamese senses (${batch}, unreviewed)`,
  languageCode: 'zh',
  pronunciationType: null,
  lockKey: 34,
  load(text) {
    const entries = parseJsonl(text, basename(file));
    const { errors, warnings } = validateEntries(entries);
    if (errors.length) throw new Error(`Translation file is invalid:\n${errors.slice(0, 20).join('\n')}`);
    return {
      sourceReferences: [{
        kind: 'translation', name: 'CC-CEDICT senses translated into Vietnamese', batch, basedOn: 'cc-cedict-zh',
        translator: 'Claude (AI-assisted), from the English senses with headword and pinyin as context',
        license: 'CC BY-SA 4.0', attribution: 'Derived from CC-CEDICT (MDBG), CC BY-SA 4.0',
        verification: 'pending_content_review',
      }],
      report: { batch, entries: entries.length, senses: entries.reduce((count, entry) => count + entry.vi.length, 0),
        meaningLocale: 'vi', reviewWarnings: warnings.slice(0, 50) },
      insert: (client, importId) => insertVietnameseSenses(client, { importId, entries }),
    };
  },
});
