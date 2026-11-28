ALTER TABLE learning.learning_grammar_points
  ADD COLUMN examples jsonb NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(examples) = 'array');
