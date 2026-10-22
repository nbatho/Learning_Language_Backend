-- Chinese radical drawing guides. No learner handwriting or scores are stored.
SET LOCAL search_path = learning, pg_catalog;

CREATE TABLE learning_radical_guides (
    guide_id uuid PRIMARY KEY,
    language_code varchar(10) NOT NULL REFERENCES learning_languages(code) CHECK (language_code = 'zh'),
    radical_number smallint NOT NULL UNIQUE CHECK (radical_number BETWEEN 1 AND 214),
    character text NOT NULL UNIQUE CHECK (char_length(character) = 1),
    symbol text NOT NULL UNIQUE CHECK (char_length(symbol) = 1),
    stroke_count smallint NOT NULL CHECK (stroke_count BETWEEN 1 AND 30),
    variants jsonb NOT NULL CHECK (jsonb_typeof(variants) = 'array'),
    guidance jsonb NOT NULL CHECK (jsonb_typeof(guidance) = 'array'),
    coordinate_system jsonb NOT NULL CHECK (jsonb_typeof(coordinate_system) = 'object'),
    strokes jsonb NOT NULL CHECK (jsonb_typeof(strokes) = 'array' AND jsonb_array_length(strokes) = stroke_count)
);

COMMENT ON TABLE learning_radical_guides IS 'Ordered drawing steps for the 214 Chinese Kangxi radicals.';
