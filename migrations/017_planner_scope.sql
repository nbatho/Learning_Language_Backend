-- Planner scope (docs/decisions-pending.md §10, §12, chốt 26/11/2026): assessment and pronunciation tasks
-- complete from work done after the task was planned, so a retake or a new practice task is never credited
-- with an earlier attempt. Existing rows get the migration time, which only affects tasks of those two kinds.
SET LOCAL search_path = learning, pg_catalog;

ALTER TABLE learning_plan_tasks ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX learning_plan_tasks_pronunciation ON learning_plan_tasks(plan_id, pronunciation_task_id)
  WHERE pronunciation_task_id IS NOT NULL;
