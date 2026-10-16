import { runDictionaryImport } from './lib/dictionary-import.js';
import { buildLexemes, parseCedict } from './lib/cedict.js';

// Usage: npm run db:import:cedict -- --inspect | --dry-run <cedict_1_0_ts_utf-8_mdbg.txt[.gz]> | --apply <file>
await runDictionaryImport({
  script: 'import-cedict.js',
  manifestKey: 'cc-cedict-zh',
  authorName: 'CC-CEDICT import (unreviewed)',
  languageCode: 'zh',
  pronunciationType: 'pinyin',
  lockKey: 31,
  load(text) {
    const { header, entries, rejected } = parseCedict(text);
    if (!entries.length || header.format !== 'ts' || !/creativecommons\.org\/licenses\/by-sa\/4\.0/.test(header.license ?? '')) {
      throw new Error('File is not a CC-CEDICT export (format=ts, CC BY-SA 4.0)');
    }
    const { lexemes, referenceOnly } = buildLexemes(entries);
    return {
      lexemes,
      sourceReferences: [{
        kind: 'external_dataset', name: 'CC-CEDICT', publisher: header.publisher ?? 'MDBG',
        url: 'https://www.mdbg.net/chinese/dictionary?page=cc-cedict', version: header.date ?? null,
        license: 'CC BY-SA 4.0', licenseUrl: header.license,
        attribution: 'CC-CEDICT, community maintained; CEDICT (C) 1997, 1998 Paul Andrew Denisowski',
        verification: 'pending_content_review',
      }],
      report: { version: header.date ?? null, entries: entries.length, rejectedLines: rejected.length, referenceOnlyEntries: referenceOnly, meaningLocale: 'en' },
    };
  },
});
