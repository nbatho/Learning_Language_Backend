// Định dạng đáp án và khóa chấm theo loại câu (docs/decisions-pending.md §7, chốt 26/11/2026).
//
// | type                  | value gửi lên                        | grading (learning_exercise_keys)          |
// |-----------------------|--------------------------------------|-------------------------------------------|
// | multiple_choice       | một option ID                        | { answer: optionId }                      |
// | true_false_not_given  | 'true' | 'false' | 'not_given'       | { answer: 'true'|'false'|'not_given' }    |
// | ordering              | mảng option ID theo thứ tự           | { acceptedSequences: [[optionId, ...]] }  |
// | matching              | { leftId: rightId, ... }             | { pairs: { leftId: rightId, ... } }       |
// | short_answer          | văn bản                              | { acceptedAnswers: [text, ...] }          |
//
// matching: exercise.options gồm cả hai cột; phần tử có side = 'left' là vế cần nối (trả về là `prompts`),
// còn lại là lựa chọn (trả về là `options`). Mỗi lựa chọn chỉ nối với một vế.
// short_answer: so sánh sau chuẩn hóa theo normalization_policy
// { caseSensitive = false, ignorePunctuation = true, ignoreWhitespace = false } (NFKC, gộp khoảng trắng).
// Mọi loại khách quan chấm trọn điểm hoặc 0.

export const TRUE_FALSE_NOT_GIVEN = ['true', 'false', 'not_given'];
export const SHORT_ANSWER_MAX = 500;
const MAX_PAIRS = 100;

const TFNG_LABELS = {
  en: { true: 'True', false: 'False', not_given: 'Not Given' },
  zh: { true: '正确', false: '错误', not_given: '未提及' },
};

const isText = (value) => typeof value === 'string';
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function publicOption(option) {
  if (!isText(option?.id) || !isText(option?.text)) return null;
  return { id: option.id, text: option.text, ...(isText(option.pinyin) ? { pinyin: option.pinyin } : {}) };
}

// The two columns the learner sees: prompts (left) only exist for matching.
export function itemChoices(type, rawOptions, languageCode) {
  const all = Array.isArray(rawOptions) ? rawOptions : [];
  if (type === 'matching') {
    return {
      prompts: all
        .filter((option) => option?.side === 'left')
        .map(publicOption)
        .filter(Boolean),
      options: all
        .filter((option) => option?.side !== 'left')
        .map(publicOption)
        .filter(Boolean),
    };
  }
  const options = all.map(publicOption).filter(Boolean);
  if (type === 'true_false_not_given' && !options.length) {
    const labels = TFNG_LABELS[languageCode] ?? TFNG_LABELS.en;
    return { options: TRUE_FALSE_NOT_GIVEN.map((id) => ({ id, text: labels[id] })) };
  }
  return { options };
}

// Returns an error message for an answer of the wrong shape, or null when the value can be saved.
export function answerProblem(type, value, choices) {
  const optionIds = new Set(choices.options.map(({ id }) => id));
  switch (type) {
    case 'multiple_choice':
      return isText(value) && optionIds.has(value) ? null : 'Must be one option ID of this item';
    case 'true_false_not_given':
      return isText(value) && optionIds.has(value) ? null : 'Must be one of true, false, not_given';
    case 'ordering':
      return Array.isArray(value) &&
        value.length &&
        new Set(value).size === value.length &&
        value.every((id) => optionIds.has(id))
        ? null
        : 'Must list distinct option IDs of this item';
    case 'matching': {
      const promptIds = new Set((choices.prompts ?? []).map(({ id }) => id));
      if (!isPlainObject(value)) return 'Must map prompt IDs to option IDs';
      const entries = Object.entries(value);
      if (!entries.length || entries.length > MAX_PAIRS) return 'Must match at least one prompt';
      if (entries.some(([left, right]) => !promptIds.has(left) || !isText(right) || !optionIds.has(right))) {
        return 'Must map prompt IDs of this item to its option IDs';
      }
      const rights = entries.map(([, right]) => right);
      return new Set(rights).size === rights.length ? null : 'Each option can be matched once';
    }
    case 'short_answer':
      if (!isText(value) || !value.trim()) return 'Must be the answer text';
      return value.length <= SHORT_ANSWER_MAX ? null : `Must be at most ${SHORT_ANSWER_MAX} characters`;
    case 'writing':
      return isText(value) && value.trim() ? null : 'Must be the written answer text';
    default:
      return 'This item type cannot be answered through this endpoint.';
  }
}

export function normalizeShortAnswer(text, policy = {}) {
  let value = String(text).normalize('NFKC').trim();
  if (policy.caseSensitive !== true) value = value.toLocaleLowerCase();
  if (policy.ignorePunctuation !== false) value = value.replace(/[\p{P}\p{S}]/gu, ' ');
  value = value.replace(/\s+/gu, policy.ignoreWhitespace === true ? '' : ' ').trim();
  return value;
}

// true/false for an objective item, null when its key format is not supported (never a guessed score).
// A blank answer is wrong: docs/database-design.md §6 "câu khách quan chưa trả lời tính sai".
export function isCorrect({ type, grading, answer, normalization }) {
  switch (type) {
    case 'multiple_choice':
      return isText(grading?.answer) ? answer === grading.answer : null;
    case 'true_false_not_given':
      return TRUE_FALSE_NOT_GIVEN.includes(grading?.answer) ? answer === grading.answer : null;
    case 'ordering': {
      const accepted = grading?.acceptedSequences;
      if (
        !Array.isArray(accepted) ||
        !accepted.length ||
        !accepted.every((sequence) => Array.isArray(sequence) && sequence.every(isText))
      )
        return null;
      return (
        Array.isArray(answer) &&
        accepted.some(
          (sequence) => sequence.length === answer.length && sequence.every((id, index) => id === answer[index]),
        )
      );
    }
    case 'matching': {
      const pairs = grading?.pairs;
      if (!isPlainObject(pairs) || !Object.keys(pairs).length || !Object.values(pairs).every(isText)) return null;
      if (!isPlainObject(answer)) return false;
      const expected = Object.entries(pairs);
      return (
        Object.keys(answer).length === expected.length && expected.every(([left, right]) => answer[left] === right)
      );
    }
    case 'short_answer': {
      const accepted = grading?.acceptedAnswers;
      if (!Array.isArray(accepted) || !accepted.length || !accepted.every((text) => isText(text) && text.trim()))
        return null;
      if (!isText(answer)) return false;
      const policy = isPlainObject(normalization) ? normalization : {};
      const given = normalizeShortAnswer(answer, policy);
      return Boolean(given) && accepted.some((text) => normalizeShortAnswer(text, policy) === given);
    }
    default:
      return null;
  }
}

export const isAnswered = ({ answer, mediaId }) =>
  Boolean(mediaId) ||
  (isText(answer) ? Boolean(answer.trim()) : Array.isArray(answer) ? answer.length > 0 : isPlainObject(answer));
