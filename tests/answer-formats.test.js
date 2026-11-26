import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  answerProblem,
  isAnswered,
  isCorrect,
  itemChoices,
  normalizeShortAnswer,
} from '../src/modules/assessments/answer-formats.js';

const matchingOptions = [
  { id: 'l1', text: 'cat', side: 'left' },
  { id: 'l2', text: 'dog', side: 'left' },
  { id: 'r1', text: 'mèo' },
  { id: 'r2', text: 'chó' },
  { id: 'r3', text: 'gà' },
];

test('choices split matching columns and give true/false/not given standard options', () => {
  assert.deepEqual(itemChoices('matching', matchingOptions, 'en'), {
    prompts: [
      { id: 'l1', text: 'cat' },
      { id: 'l2', text: 'dog' },
    ],
    options: [
      { id: 'r1', text: 'mèo' },
      { id: 'r2', text: 'chó' },
      { id: 'r3', text: 'gà' },
    ],
  });
  assert.deepEqual(itemChoices('true_false_not_given', [], 'zh').options.map(({ id, text }) => `${id}:${text}`), [
    'true:正确',
    'false:错误',
    'not_given:未提及',
  ]);
  assert.deepEqual(itemChoices('true_false_not_given', [], 'en').options.at(-1), { id: 'not_given', text: 'Not Given' });
  // Authored options win over the standard ones.
  assert.deepEqual(itemChoices('true_false_not_given', [{ id: 'true', text: 'Đúng' }], 'en').options, [
    { id: 'true', text: 'Đúng' },
  ]);
  assert.deepEqual(itemChoices('short_answer', [], 'en'), { options: [] });
});

test('answers of the wrong shape are rejected before they are saved', () => {
  const tfng = itemChoices('true_false_not_given', [], 'en');
  assert.equal(answerProblem('true_false_not_given', 'not_given', tfng), null);
  assert.ok(answerProblem('true_false_not_given', 'maybe', tfng));
  const matching = itemChoices('matching', matchingOptions, 'en');
  assert.equal(answerProblem('matching', { l1: 'r1' }, matching), null, 'partial matches autosave');
  assert.equal(answerProblem('matching', { l1: 'r1', l2: 'r2' }, matching), null);
  assert.ok(answerProblem('matching', { l1: 'r1', l2: 'r1' }, matching), 'an option is used once');
  assert.ok(answerProblem('matching', { r1: 'l1' }, matching), 'keys are prompts, values are options');
  assert.ok(answerProblem('matching', {}, matching));
  assert.ok(answerProblem('matching', ['r1'], matching));
  assert.equal(answerProblem('short_answer', ' Paris ', { options: [] }), null);
  assert.ok(answerProblem('short_answer', '   ', { options: [] }));
  assert.ok(answerProblem('short_answer', 'x'.repeat(501), { options: [] }));
  assert.ok(answerProblem('short_answer', ['Paris'], { options: [] }));
});

test('grading follows the key formats and never guesses a malformed key', () => {
  assert.equal(isCorrect({ type: 'true_false_not_given', grading: { answer: 'false' }, answer: 'false' }), true);
  assert.equal(isCorrect({ type: 'true_false_not_given', grading: { answer: 'false' }, answer: null }), false);
  assert.equal(isCorrect({ type: 'true_false_not_given', grading: { answer: 'no' }, answer: 'no' }), null);

  const pairs = { l1: 'r1', l2: 'r2' };
  assert.equal(isCorrect({ type: 'matching', grading: { pairs }, answer: { l2: 'r2', l1: 'r1' } }), true);
  assert.equal(isCorrect({ type: 'matching', grading: { pairs }, answer: { l1: 'r1' } }), false, 'all or nothing');
  assert.equal(isCorrect({ type: 'matching', grading: { pairs }, answer: { l1: 'r2', l2: 'r1' } }), false);
  assert.equal(isCorrect({ type: 'matching', grading: { pairs }, answer: null }), false);
  assert.equal(isCorrect({ type: 'matching', grading: { pairs: {} }, answer: {} }), null);

  const accepted = { acceptedAnswers: ['Paris', 'Thủ đô Paris'] };
  assert.equal(isCorrect({ type: 'short_answer', grading: accepted, answer: '  paris!! ' }), true);
  assert.equal(isCorrect({ type: 'short_answer', grading: accepted, answer: 'THỦ   ĐÔ, Paris.' }), true);
  assert.equal(isCorrect({ type: 'short_answer', grading: accepted, answer: 'London' }), false);
  assert.equal(isCorrect({ type: 'short_answer', grading: accepted, answer: '!!!' }), false);
  assert.equal(
    isCorrect({ type: 'short_answer', grading: accepted, answer: 'paris', normalization: { caseSensitive: true } }),
    false,
  );
  assert.equal(isCorrect({ type: 'short_answer', grading: { acceptedAnswers: [] }, answer: 'x' }), null);
  // Full-width characters and spacing typed with a Chinese keyboard.
  assert.equal(
    isCorrect({
      type: 'short_answer',
      grading: { acceptedAnswers: ['北京'] },
      answer: '北 京。',
      normalization: { ignoreWhitespace: true },
    }),
    true,
  );
  assert.equal(normalizeShortAnswer('ＡＢＣ，  d'), 'abc d');
});

test('an essay counts as answered only with text or a recording', () => {
  assert.equal(isAnswered({ answer: null, mediaId: null }), false);
  assert.equal(isAnswered({ answer: '   ', mediaId: null }), false);
  assert.equal(isAnswered({ answer: 'Hello', mediaId: null }), true);
  assert.equal(isAnswered({ answer: null, mediaId: 'm1' }), true);
});
