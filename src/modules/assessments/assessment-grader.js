import { unavailable } from '../../shared/errors/app-error.js';

export const AI_REVIEWER_ID = '00000000-0000-4000-8000-000000000001';
export const AI_INITIAL_SCORE_REASON = 'ai_initial_score';

const LOCALE_NAMES = Object.freeze({
  vi: 'Vietnamese',
  en: 'English',
  zh: 'Simplified Chinese',
});

const GRADING_RESPONSE_SCHEMA = Object.freeze({
  type: 'OBJECT',
  properties: {
    criteria: {
      type: 'ARRAY',
      items: { type: 'INTEGER' },
    },
    feedback: { type: 'STRING' },
  },
  required: ['criteria', 'feedback'],
});

function formatRubricCriteria(criteria) {
  return (Array.isArray(criteria) ? criteria : [])
    .slice(0, 4)
    .map((criterion, index) => {
      const title = typeof criterion?.title === 'string' ? criterion.title.trim() : `Criterion ${index + 1}`;
      const description = typeof criterion?.description === 'string' ? criterion.description.trim() : '';
      const levels = Array.isArray(criterion?.levels)
        ? criterion.levels
            .map((level, band) => (typeof level === 'string' && level.trim() ? `    ${band}: ${level.trim()}` : null))
            .filter(Boolean)
        : [];
      return [`${index + 1}. ${title}${description ? ` — ${description}` : ''}`, ...(levels.length ? levels : [])].join(
        '\n',
      );
    })
    .join('\n');
}

export function buildGradingSystemPrompt({ languageCode, skill, explanationLocale = 'vi' }) {
  const target = languageCode === 'zh' ? 'Mandarin Chinese (HSK)' : 'English (IELTS Academic / practical learning)';
  const feedbackLang = LOCALE_NAMES[explanationLocale] ?? 'Vietnamese';
  const skillLabel = skill === 'speaking' ? 'speaking recording' : 'writing response';
  return [
    `You are a fair, strict rubric-based grader evaluating a learner's ${target} ${skillLabel}.`,
    'Score each of the 4 rubric criteria in the exact order given, using integers from 0 to 5.',
    '0 means blank, silent, unintelligible, or completely off-topic; 5 means strong mastery for the prompt level.',
    `Write concise, constructive feedback (2-4 sentences) in ${feedbackLang}: mention 1 strength and 1-2 concrete improvements.`,
    'Do not claim an official IELTS band or HSK certificate score; evaluate strictly against the internal 0-5 rubric.',
    'Return ONLY valid JSON matching {"criteria":[int,int,int,int],"feedback":"string"}.',
  ].join('\n');
}

export function parseRubricGradingResponse(rawText) {
  const cleaned = String(rawText ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw unavailable('AI rubric grader returned invalid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.criteria) || parsed.criteria.length !== 4) {
    throw unavailable('AI rubric grader returned an invalid criteria array.');
  }
  const criteria = parsed.criteria.map((value) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) throw unavailable('AI rubric grader returned a non-numeric criterion score.');
    return Math.min(5, Math.max(0, Math.round(numeric)));
  });
  const score = criteria.reduce((sum, value) => sum + value, 0) * 5;
  const feedback =
    typeof parsed.feedback === 'string' && parsed.feedback.trim()
      ? parsed.feedback.trim().slice(0, 2000)
      : 'Đã hoàn tất chấm tự động theo 4 tiêu chí rubric.';
  return { criteria, score, feedback };
}

export async function gradeSectionWithAi({
  skill,
  languageCode,
  prompt,
  stimulusText = null,
  rubricCriteria,
  answerText = null,
  audioBuffer = null,
  audioMimeType = 'audio/wav',
  explanationLocale = 'vi',
  aiClient,
}) {
  if (!aiClient || typeof aiClient.generateReply !== 'function') {
    throw unavailable('AI grading is not configured.');
  }
  const systemPrompt = buildGradingSystemPrompt({ languageCode, skill, explanationLocale });
  const textSections = [
    `Task skill: ${skill}`,
    `Task prompt:\n${prompt}`,
    ...(stimulusText ? [`Reference reading/material:\n${stimulusText}`] : []),
    `Rubric (score each criterion from 0 to 5 in this exact order):\n${formatRubricCriteria(rubricCriteria)}`,
  ];

  const parts = [];
  if (skill === 'speaking') {
    if (!audioBuffer || audioBuffer.length === 0) {
      throw unavailable('Speaking audio recording could not be loaded for AI grading.');
    }
    textSections.push(
      'Evaluate the attached learner audio recording directly against the 4 rubric criteria in order. If the audio is silent or unrelated to the prompt, score accordingly.',
    );
    parts.push({ text: textSections.join('\n\n') });
    parts.push({
      inlineData: {
        mimeType: audioMimeType || 'audio/wav',
        data: audioBuffer.toString('base64'),
      },
    });
  } else {
    textSections.push(`Learner written submission:\n${String(answerText ?? '').trim()}`);
    parts.push({ text: textSections.join('\n\n') });
  }

  const reply = await aiClient.generateReply({
    systemPrompt,
    messages: [{ role: 'user', parts }],
    temperature: 0.2,
    maxOutputTokens: 1024,
    responseMimeType: 'application/json',
    responseSchema: GRADING_RESPONSE_SCHEMA,
  });
  const graded = parseRubricGradingResponse(reply.text);
  return {
    ...graded,
    model: reply.model ?? null,
    latencyMs: reply.latencyMs ?? null,
  };
}
