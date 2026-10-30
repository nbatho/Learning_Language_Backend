import { notFound, validationError } from '../../shared/errors/app-error.js';
import { FEATURE_CODES, isFeatureEnabled } from './feature-catalog.js';
import * as repository from './features.repository.js';

export async function getAvailableFeatures({ input } = {}) {
  const course = await repository.getVisibleCourse({ courseId: input.params.courseId });
  if (!course) throw notFound('Published course was not found.');
  return Object.fromEntries(
    FEATURE_CODES.map((code) => [code, isFeatureEnabled(code, course.capabilities, course.featureFlags)]),
  );
}

export async function updateLanguageFeatures({ input } = {}) {
  const features = await repository.mergeLanguageFeatures({
    languageCode: input.params.languageCode,
    features: requireChanges(input.body),
  });
  if (!features) throw notFound('Language was not found.');
  return knownFlags(features);
}

export async function updateCourseFeatures({ input } = {}) {
  const features = await repository.mergeCourseFeatures({
    courseId: input.params.courseId,
    features: requireChanges(input.body),
  });
  if (!features) throw notFound('Course was not found.');
  return knownFlags(features);
}

function requireChanges(body) {
  const changes = knownFlags(body);
  if (!Object.keys(changes).length) throw validationError('Provide at least one feature flag.');
  return changes;
}

function knownFlags(flags) {
  return Object.fromEntries(
    FEATURE_CODES.filter((code) => typeof flags?.[code] === 'boolean').map((code) => [code, flags[code]]),
  );
}
