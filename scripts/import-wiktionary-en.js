import { runDictionaryImport } from './lib/dictionary-import.js';
import { buildEnglishLexemes, parseWiktionaryEnglish } from './lib/wiktionary-en.js';

// Source: https://kaikki.org/viwiktionary/Tiếng%20Anh/ (English entries of the Vietnamese Wiktionary).
// Usage: npm run db:import:wiktionary-en -- --inspect | --dry-run <kaikki.org-dictionary-TiếngAnh.jsonl[.gz]> | --apply <file>
await runDictionaryImport({
  script: 'import-wiktionary-en.js',
  manifestKey: 'vi-wiktionary-en',
  authorName: 'Vietnamese Wiktionary import (unreviewed)',
  languageCode: 'en',
  pronunciationType: 'ipa',
  lockKey: 32,
  load(text) {
    const { entries, rejected, otherLanguages } = parseWiktionaryEnglish(text);
    if (entries.length < 1000 || otherLanguages) throw new Error('File is not the wiktextract English extract of the Vietnamese Wiktionary');
    const { lexemes, skippedSenses } = buildEnglishLexemes(entries);
    return {
      lexemes,
      sourceReferences: [{
        kind: 'external_dataset', name: 'Wiktionary tiếng Việt (English entries)', publisher: 'Wikimedia Foundation; extracted by wiktextract/kaikki.org',
        url: 'https://kaikki.org/viwiktionary/Ti%E1%BA%BFng%20Anh/index.html', wiki: 'https://vi.wiktionary.org/',
        license: 'CC BY-SA 4.0 / GFDL', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        attribution: 'Wiktionary contributors; Tatu Ylonen, Wiktextract (LREC 2022). Audio: Wikimedia Commons, per-file licenses.',
        verification: 'pending_content_review',
      }],
      report: { entries: entries.length, rejectedLines: rejected, skippedSenses, meaningLocale: 'vi' },
    };
  },
});
