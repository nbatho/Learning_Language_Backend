ALTER TABLE learning.learning_units ADD COLUMN import_id uuid
  REFERENCES learning.learning_content_imports(id);
