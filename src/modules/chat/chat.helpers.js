export const MAX_CONTEXT_MESSAGES = 16;
export const MAX_CONTEXT_CHARS = 12000;
const MAX_AUTO_TITLE_LENGTH = 60;

const LOCALE_NAMES = Object.freeze({
  vi: 'Vietnamese',
  en: 'English',
  zh: 'Simplified Chinese',
});

export function buildSystemPrompt({ languageCode, explanationLocale = 'vi', course = null }) {
  const explainIn = LOCALE_NAMES[explanationLocale] ?? 'Vietnamese';
  const targetLanguage =
    languageCode === 'zh' ? 'Mandarin Chinese (Simplified, HSK curriculum)' : 'English (IELTS Academic & daily usage)';

  const lines = [
    `You are a supportive, concise language learning tutor helping a learner study ${targetLanguage}.`,
    `Explain concepts, corrections, and tips in ${explainIn} unless the learner explicitly asks to practice purely in the target language.`,
  ];

  if (languageCode === 'zh') {
    lines.push(
      'Whenever you introduce or correct Chinese words or example sentences, include Simplified Hanzi, tone-marked Pinyin, and the meaning.',
    );
  } else {
    lines.push(
      'Whenever you correct an English sentence, briefly point out the key grammar or vocabulary fix and give a natural example.',
    );
  }

  if (course) {
    const levelInfo = course.levelLabel
      ? ` (level: ${course.levelLabel})`
      : course.targetBand
        ? ` (target band: ${course.targetBand})`
        : '';
    lines.push(`Current course context: ${course.title}${levelInfo}. Keep examples matched to this level.`);
  }

  lines.push(
    'Stay focused on language learning (vocabulary, grammar, reading, writing, listening, speaking, pronunciation, and study practice).',
    'Keep answers clear, structured, and mobile-friendly without unnecessary filler. Do not fabricate official exam scores.',
  );
  return lines.join('\n');
}

// Keep the newest messages within both message-count and character budgets, preserving chronological order.
export function trimContextMessages(messages, maxChars = MAX_CONTEXT_CHARS) {
  const kept = [];
  let total = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i];
    const length = item.content.length;
    if (kept.length > 0 && total + length > maxChars) break;
    kept.push({ role: item.role, content: item.content });
    total += length;
  }
  return kept.reverse();
}

export function deriveSessionTitle(content) {
  const singleLine = content.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= MAX_AUTO_TITLE_LENGTH) return singleLine;
  return `${singleLine.slice(0, MAX_AUTO_TITLE_LENGTH - 1).trimEnd()}…`;
}

export function encodeCursor(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor(cursor) {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}
