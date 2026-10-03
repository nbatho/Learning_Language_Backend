-- Community is no longer part of the product. Apply only after backing up
-- any community data that must be retained. Historical migrations stay intact.
SET LOCAL search_path = learning, pg_catalog;

DROP TABLE learning_community_reports;
DROP TABLE learning_community_comments;
DROP TABLE learning_community_posts;
DROP TABLE learning_community_memberships;
DROP TABLE learning_community_groups;

UPDATE learning_languages
SET capabilities = capabilities #- '{features,community}'
WHERE capabilities->'features' ? 'community';

UPDATE learning_courses
SET feature_flags = feature_flags - 'community'
WHERE feature_flags ? 'community';

-- Keep audit_events, requests and notifications for the remaining features.
