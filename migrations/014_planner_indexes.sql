-- Planner lookups that the indexes of 003 do not cover: tasks of a course by start time (calendar, any
-- status), tasks of a plan by start time (weekly budget), and the current plan of a course in any
-- status (learning_one_active_plan only covers active plans). Indexes only; no data changes.
SET LOCAL search_path = learning, pg_catalog;

CREATE INDEX learning_tasks_by_course ON learning_plan_tasks(user_id, course_id, scheduled_at);
CREATE INDEX learning_tasks_by_plan_start ON learning_plan_tasks(plan_id, scheduled_at);
CREATE INDEX learning_plans_by_course ON learning_study_plans(user_id, course_id);
