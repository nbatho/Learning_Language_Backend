-- Rubric criterion IDs (docs/decisions-pending.md §9): chấm qua API khớp điểm với tiêu chí theo UUID, nên
-- rubric thiếu ID chỉ báo lỗi lúc người chấm gửi điểm (409). Backfill cấp ID cho rubric cũ rồi chặn ngay khi
-- import: cả hai dạng đều được, UUID dạng chuỗi hoặc object có "id", miễn bốn ID khác nhau.
-- Rubric là append-only, nhưng thêm ID không đổi nội dung tiêu chí và chưa có điểm nào chấm được để lệ thuộc
-- vào hình dạng cũ (chấm sẽ 409 trước đó), nên backfill tắt trigger immutable trong đúng một câu lệnh.
SET LOCAL search_path = learning, pg_catalog;

CREATE FUNCTION learning_criterion_id(criterion jsonb) RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = learning, pg_catalog AS $$
  SELECT lower(id) FROM (SELECT CASE jsonb_typeof(criterion)
    WHEN 'string' THEN criterion #>> '{}' WHEN 'object' THEN criterion ->> 'id' END AS id) t
  WHERE id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
$$;

ALTER TABLE learning_rubrics DISABLE TRIGGER learning_rubric_immutable;
UPDATE learning_rubrics r SET criteria = fixed.criteria
FROM (
  SELECT r2.id, jsonb_agg(
    CASE
      WHEN learning_criterion_id(c) IS NOT NULL THEN c
      WHEN jsonb_typeof(c) = 'object' THEN jsonb_set(c, '{id}', to_jsonb(gen_random_uuid()))
      -- A plain string that is not a UUID was the criterion's title all along; keep it as one.
      ELSE jsonb_build_object('id', gen_random_uuid(), 'title', c #>> '{}')
    END ORDER BY ord) AS criteria
  FROM learning_rubrics r2, jsonb_array_elements(r2.criteria) WITH ORDINALITY AS t(c, ord)
  GROUP BY r2.id
) fixed
WHERE r.id = fixed.id AND r.criteria IS DISTINCT FROM fixed.criteria;
ALTER TABLE learning_rubrics ENABLE TRIGGER learning_rubric_immutable;

CREATE FUNCTION learning_validate_rubric() RETURNS trigger LANGUAGE plpgsql
SET search_path = learning, pg_catalog AS $$
DECLARE identified integer;
BEGIN
  SELECT count(DISTINCT learning_criterion_id(c)) INTO identified
    FROM jsonb_array_elements(NEW.criteria) AS c;
  IF identified <> 4 THEN
    RAISE EXCEPTION 'Each rubric criterion needs its own UUID id to be scored against';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER learning_rubric_validate BEFORE INSERT ON learning_rubrics
FOR EACH ROW EXECUTE FUNCTION learning_validate_rubric();
