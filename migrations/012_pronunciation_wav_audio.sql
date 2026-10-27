-- Pronunciation audio is graded by Azure Speech (REST short audio), which accepts WAV PCM 16 kHz mono,
-- not MP4/AAC. Allow audio/wav; keep the old types for assessment media and existing rows.
SET LOCAL search_path = learning, pg_catalog;

ALTER TABLE learning_media_objects DROP CONSTRAINT learning_media_objects_content_type_check;
ALTER TABLE learning_media_objects ADD CONSTRAINT learning_media_objects_content_type_check
  CHECK (content_type IN ('audio/mp4', 'audio/aac', 'audio/wav'));

COMMENT ON COLUMN learning_media_objects.content_type IS
  'audio/wav (PCM 16 kHz mono) for pronunciation grading; audio/mp4 and audio/aac kept for assessment media.';
