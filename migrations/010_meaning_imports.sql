-- Senses added after their lexeme (for example Vietnamese translations of CC-CEDICT senses) carry their own
-- content import and stay hidden until that import is approved. NULL keeps the existing rule: the sense
-- belongs to the lexeme's import.
SET LOCAL search_path = learning, pg_catalog;

ALTER TABLE learning_meanings ADD COLUMN import_id uuid REFERENCES learning_content_imports(id);
CREATE INDEX learning_meanings_import ON learning_meanings(import_id) WHERE import_id IS NOT NULL;
