// Static feature codes replace the three feature catalog/junction tables.
// Course.feature_flags overrides language.capabilities.features when present.
export const FEATURE_CODES = Object.freeze([
  'vocabulary',
  'srs',
  'grammar',
  'listening',
  'reading',
  'writing',
  'speaking',
  'pronunciation',
  'ocr',
  'assessment',
  'games',
  'planner',
]);

export function isFeatureEnabled(code, languageCapabilities, courseFeatureFlags = {}) {
  if (!FEATURE_CODES.includes(code)) return false;
  const languageValue = languageCapabilities?.features?.[code];
  const courseValue = courseFeatureFlags?.[code];
  return courseValue === undefined ? languageValue === true : courseValue === true && languageValue === true;
}
