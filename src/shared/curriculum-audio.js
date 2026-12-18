import versions from './curriculum-audio-versions.json' with { type: 'json' };

export const curriculumAudioMount = '/media/curriculum';
const curriculumAudioPattern = new RegExp('^(https?://[^/?#]+)?(/media/curriculum/)([a-f0-9]{64}[.]wav)([?#].*)?$');

export function currentCurriculumAudioUrl(value) {
  if (typeof value !== 'string') return value;
  // Match versioned curriculum WAVs while retaining the origin and any query string.
  const match = curriculumAudioPattern.exec(value);
  if (!match) return value;
  const [, origin = '', prefix, file, suffix = ''] = match;
  const replacement = versions[file];
  return replacement ? origin + prefix + replacement + suffix : value;
}
