-- The API searches zh pronunciation by the CC-CEDICT key: no tone marks, spaces or apostrophes, ü folded to u
-- (scripts/lib/cedict.js normalizePinyin). Course-imported lexemes kept their own spaced key ("ni hao"), so pinyin
-- searches missed them. Recompute only keys that are not already in that form; CC-CEDICT keys stay as they are.
-- Precomposed tone vowels are mapped explicitly; decomposed marks go with the other non [a-z0-9] characters.
SET LOCAL search_path = learning, pg_catalog;

UPDATE learning_lexemes
SET normalized_pronunciation = NULLIF(regexp_replace(lower(translate(pronunciation,
    'āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛÜÊ',
    'aaaaeeeeiiiioooouuuuuuuuueaaaaeeeeiiiioooouuuuuuuuue')), '[^a-z0-9]', '', 'g'), '')
WHERE language_code = 'zh' AND pronunciation IS NOT NULL
  AND (normalized_pronunciation IS NULL OR normalized_pronunciation ~ '[^a-z0-9]');
