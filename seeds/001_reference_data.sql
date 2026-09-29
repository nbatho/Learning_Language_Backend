-- Only reference configuration. No users, unreviewed course content or fabricated grades.
SET LOCAL search_path = learning, pg_catalog;
INSERT INTO learning_languages(code, name, capabilities) VALUES
  ('zh', 'Tiếng Trung', '{"ocrScript":"chinese","pronunciationType":"pinyin","features":{"vocabulary":true,"srs":true,"grammar":true,"listening":true,"reading":true,"writing":true,"speaking":true,"pronunciation":true,"ocr":true,"assessment":true,"games":true,"planner":true,"community":false}}'),
  ('en', 'Tiếng Anh', '{"ocrScript":"latin","pronunciationType":"ipa","features":{"vocabulary":true,"srs":true,"grammar":true,"listening":true,"reading":true,"writing":true,"speaking":true,"pronunciation":true,"ocr":true,"assessment":true,"games":true,"planner":true,"community":false}}')
ON CONFLICT (code) DO UPDATE SET capabilities = CASE
  WHEN learning_languages.capabilities ? 'features' THEN learning_languages.capabilities
  ELSE learning_languages.capabilities || jsonb_build_object('features', excluded.capabilities->'features') END;
